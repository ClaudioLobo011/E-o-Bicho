using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Printing;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace PdvLocalAgent
{
    public class Program
    {
        private static readonly string Version = "1.1.17";
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer();
        private static AgentConfig Config;
        private static Logger Log;
        private static BlockingCollection<PrintJob> Queue;
        private static ConcurrentDictionary<string, PrintJob> Jobs = new ConcurrentDictionary<string, PrintJob>();
        private static Thread Worker;
        private static HttpListener Listener;
        private static CodePageInfo CodePage;
        private static bool UpdateInProgress;

        public static void Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string configPath = Path.Combine(baseDir, "agent-config.json");
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--config" && i + 1 < args.Length)
                {
                    configPath = args[i + 1];
                    i++;
                }
            }

            Config = AgentConfig.Load(configPath);
            Log = new Logger(baseDir);
            CodePage = CodePageInfo.Resolve(Config.codePage);
            Serializer.MaxJsonLength = Math.Max(Config.maxBodyBytes, 1024 * 1024);

            Queue = new BlockingCollection<PrintJob>(new ConcurrentQueue<PrintJob>(), Config.queueMax);
            Worker = new Thread(ProcessQueue) { IsBackground = true };
            Worker.Start();

            Console.CancelKeyPress += (sender, eventArgs) =>
            {
                eventArgs.Cancel = true;
                Stop();
            };

            StartHttpServer();
        }

        private static void StartHttpServer()
        {
            string prefix = string.Format("http://{0}:{1}/", Config.host, Config.port);
            Listener = new HttpListener();
            Listener.Prefixes.Add(prefix);
            Listener.Start();
            Log.Info("PDV local agent running at " + prefix);

            while (Listener.IsListening)
            {
                try
                {
                    var context = Listener.GetContext();
                    ThreadPool.QueueUserWorkItem(_ => HandleRequest(context));
                }
                catch (HttpListenerException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    Log.Error("Listener error: " + ex);
                }
            }
        }

        private static void Stop()
        {
            try
            {
                if (Listener != null)
                {
                    Listener.Stop();
                }
            }
            catch
            {
            }

            try
            {
                if (Queue != null)
                {
                    Queue.CompleteAdding();
                }
            }
            catch
            {
            }

            Log.Info("Agent stopped.");
        }

        private static void HandleRequest(HttpListenerContext context)
        {
            var request = context.Request;
            var response = context.Response;
            try
            {
                AddCorsHeaders(response);
                if (request.HttpMethod == "OPTIONS")
                {
                    response.StatusCode = 204;
                    response.Close();
                    return;
                }

                var path = request.Url.AbsolutePath ?? "/";
                if (request.HttpMethod == "GET" && path == "/health")
                {
                    SendJson(response, 200, new
                    {
                        ok = true,
                        version = Version,
                        supportsMultipleFiscalQr = true,
                        supportsBoldLarge = true,
                        supportsAgendaDelivery = true,
                        supportsCutMargin = true,
                        rasterBuild = "bands128-20260924",
                        queue = new
                        {
                            pending = Queue.Count,
                            processing = FindCurrentJobId()
                        }
                    });
                    return;
                }

                if (request.HttpMethod == "GET" && path == "/printers")
                {
                    var printers = new List<string>();
                    foreach (string printer in PrinterSettings.InstalledPrinters)
                    {
                        printers.Add(printer);
                    }
                    SendJson(response, 200, new { ok = true, printers = printers });
                    return;
                }

                if (request.HttpMethod == "GET" && path.StartsWith("/jobs/", StringComparison.OrdinalIgnoreCase))
                {
                    var jobId = path.Substring("/jobs/".Length).Trim();
                    if (string.IsNullOrWhiteSpace(jobId))
                    {
                        SendJson(response, 400, new { ok = false, error = "job-id-required" });
                        return;
                    }
                    PrintJob job;
                    if (Jobs.TryGetValue(jobId, out job))
                    {
                        SendJson(response, 200, new { ok = true, job = job.ToResponse() });
                        return;
                    }
                    SendJson(response, 404, new { ok = false, error = "job-not-found" });
                    return;
                }

                if (request.HttpMethod == "GET" && path == "/queue")
                {
                    var items = new List<object>();
                    foreach (var entry in Jobs.Values)
                    {
                        items.Add(entry.ToResponse());
                    }
                    SendJson(response, 200, new { ok = true, jobs = items });
                    return;
                }
                if (request.HttpMethod == "POST" && path == "/print-json")
                {
                    var body = ReadBody(request, Config.maxBodyBytes);
                    var payload = Serializer.Deserialize<PrintRequest>(body);
                    if (payload == null || payload.document == null)
                    {
                        SendJson(response, 400, new { ok = false, error = "invalid-payload" });
                        return;
                    }

                    string printerName = ResolvePrinterName(payload.printerName);
                    if (string.IsNullOrWhiteSpace(printerName))
                    {
                        SendJson(response, 400, new { ok = false, error = "printer-not-found" });
                        return;
                    }

                    int copies = NormalizeCopies(payload.copies);
                    payload.document.paperWidth = NormalizePaperWidth(payload.document.paperWidth);
                    if (string.IsNullOrWhiteSpace(payload.document.paperWidth))
                    {
                        payload.document.paperWidth = NormalizePaperWidth(Config.paperWidth);
                    }

                    var job = new PrintJob
                    {
                        Id = Guid.NewGuid().ToString("N"),
                        Name = string.IsNullOrWhiteSpace(payload.jobName)
                            ? (payload.document.title ?? "Documento")
                            : payload.jobName,
                        PrinterName = printerName,
                        Copies = copies,
                        Document = payload.document,
                        CreatedAt = DateTime.UtcNow,
                        Status = "queued"
                    };

                    if (!Queue.TryAdd(job))
                    {
                        SendJson(response, 429, new { ok = false, error = "queue-full" });
                        return;
                    }

                    Jobs[job.Id] = job;
                    SendJson(response, 200, new { ok = true, queued = true, jobId = job.Id });
                    return;
                }

                if (request.HttpMethod == "POST" && path == "/preview-json")
                {
                    var body = ReadBody(request, Config.maxBodyBytes);
                    var payload = Serializer.Deserialize<PrintRequest>(body);
                    if (payload == null || payload.document == null)
                    {
                        SendJson(response, 400, new { ok = false, error = "invalid-payload" });
                        return;
                    }
                    payload.document.paperWidth = NormalizePaperWidth(payload.document.paperWidth);
                    if (string.IsNullOrWhiteSpace(payload.document.paperWidth))
                    {
                        payload.document.paperWidth = NormalizePaperWidth(Config.paperWidth);
                    }
                    var renderer = new ReceiptRenderer(payload.document.paperWidth, CodePage);
                    byte[] png = renderer.RenderPreviewPng(payload.document);
                    SendJson(response, 200, new
                    {
                        ok = true,
                        mimeType = "image/png",
                        image = "data:image/png;base64," + Convert.ToBase64String(png)
                    });
                    return;
                }

                if (request.HttpMethod == "POST" && path == "/update")
                {
                    if (!IsLocalRequest(request))
                    {
                        SendJson(response, 403, new { ok = false, error = "forbidden" });
                        return;
                    }

                    if (UpdateInProgress)
                    {
                        SendJson(response, 409, new { ok = false, error = "update-in-progress" });
                        return;
                    }

                    if (Queue.Count > 0 || !string.IsNullOrWhiteSpace(FindCurrentJobId()))
                    {
                        SendJson(response, 409, new { ok = false, error = "queue-busy" });
                        return;
                    }

                    var body = ReadBody(request, Config.maxBodyBytes);
                    var payload = Serializer.Deserialize<UpdateRequest>(body);
                    if (payload == null || string.IsNullOrWhiteSpace(payload.downloadUrl))
                    {
                        SendJson(response, 400, new { ok = false, error = "download-url-required" });
                        return;
                    }

                    if (!StartUpdateProcess(payload.downloadUrl))
                    {
                        SendJson(response, 500, new { ok = false, error = "update-failed" });
                        return;
                    }

                    UpdateInProgress = true;
                    SendJson(response, 200, new { ok = true, updating = true });
                    return;
                }

                if (request.HttpMethod == "POST" && path == "/print")
                {
                    SendJson(response, 400, new { ok = false, error = "not-supported" });
                    return;
                }

                SendJson(response, 404, new { ok = false, error = "not-found" });
            }
            catch (InvalidOperationException ex)
            {
                SendJson(response, 400, new { ok = false, error = ex.Message });
            }
            catch (Exception ex)
            {
                Log.Error("Request error: " + ex);
                try
                {
                    SendJson(response, 500, new { ok = false, error = "server-error" });
                }
                catch
                {
                }
            }
            finally
            {
                try
                {
                    response.Close();
                }
                catch
                {
                }
            }
        }
        private static void ProcessQueue()
        {
            foreach (var job in Queue.GetConsumingEnumerable())
            {
                job.Status = "printing";
                job.StartedAt = DateTime.UtcNow;
                Jobs[job.Id] = job;
                var stopwatch = Stopwatch.StartNew();
                Log.Info(string.Format("[print] started id={0} name={1} printer=\"{2}\" copies={3}", job.Id, job.Name, job.PrinterName, job.Copies));

                try
                {
                    ExecuteJob(job);
                    job.Status = "done";
                    job.Error = string.Empty;
                    Log.Info(string.Format("[print] done id={0} name={1} ({2}ms)", job.Id, job.Name, stopwatch.ElapsedMilliseconds));
                }
                catch (TimeoutException ex)
                {
                    job.Status = "timeout";
                    job.Error = ex.Message;
                    Log.Error(string.Format("[print] timeout id={0} name={1} ({2}ms)", job.Id, job.Name, stopwatch.ElapsedMilliseconds));
                    Log.Error(ex.ToString());
                }
                catch (Exception ex)
                {
                    job.Status = "error";
                    job.Error = ex.Message;
                    Log.Error(string.Format("[print] error id={0} name={1} ({2}ms)", job.Id, job.Name, stopwatch.ElapsedMilliseconds));
                    Log.Error(ex.ToString());
                }
                finally
                {
                    stopwatch.Stop();
                    job.CompletedAt = DateTime.UtcNow;
                    Jobs[job.Id] = job;
                }
            }
        }

        private static void ExecuteJob(PrintJob job)
        {
            if (job == null || job.Document == null)
            {
                throw new InvalidOperationException("document-empty");
            }

            int timeoutMs = Config.printWaitMs;
            Exception error = null;
            var thread = new Thread(() =>
            {
                try
                {
                    PrintDocumentRaw(job);
                }
                catch (Exception ex)
                {
                    error = ex;
                }
            }) { IsBackground = true };
            thread.Start();

            if (timeoutMs > 0)
            {
                if (!thread.Join(timeoutMs))
                {
                    throw new TimeoutException("print-timeout");
                }
            }
            else
            {
                thread.Join();
            }

            if (error != null)
            {
                throw error;
            }
        }

        private static void PrintDocumentRaw(PrintJob job)
        {
            var renderer = new ReceiptRenderer(job.Document.paperWidth, CodePage);
            byte[] bytes = renderer.Render(job.Document);
            for (int i = 0; i < job.Copies; i++)
            {
                if (!RawPrinterHelper.SendBytesToPrinter(job.PrinterName, bytes))
                {
                    throw new InvalidOperationException("print-failed");
                }
            }
        }

        private static string ResolvePrinterName(string requestedName)
        {
            string name = string.IsNullOrWhiteSpace(requestedName) ? string.Empty : requestedName.Trim();
            if (!string.IsNullOrWhiteSpace(name) && Config.printerAliases != null)
            {
                string alias;
                if (Config.printerAliases.TryGetValue(name, out alias))
                {
                    name = alias;
                }
            }

            if (string.IsNullOrWhiteSpace(name))
            {
                name = string.IsNullOrWhiteSpace(Config.defaultPrinter) ? new PrinterSettings().PrinterName : Config.defaultPrinter;
            }

            if (string.IsNullOrWhiteSpace(name))
            {
                return null;
            }

            foreach (string printer in PrinterSettings.InstalledPrinters)
            {
                if (string.Equals(printer, name, StringComparison.OrdinalIgnoreCase))
                {
                    return printer;
                }
            }

            return null;
        }

        private static int NormalizeCopies(int copies)
        {
            if (copies <= 0)
            {
                copies = 1;
            }
            if (Config.maxCopies > 0)
            {
                copies = Math.Min(copies, Config.maxCopies);
            }
            return copies;
        }

        private static string NormalizePaperWidth(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return string.Empty;
            }
            var normalized = value.Trim().ToLowerInvariant();
            if (normalized == "80" || normalized == "80mm")
            {
                return "80mm";
            }
            if (normalized == "58" || normalized == "58mm")
            {
                return "58mm";
            }
            return string.Empty;
        }

        private static string FindCurrentJobId()
        {
            foreach (var entry in Jobs.Values)
            {
                if (entry.Status == "printing")
                {
                    return entry.Id;
                }
            }
            return string.Empty;
        }

        private static string ReadBody(HttpListenerRequest request, int maxBytes)
        {
            if (request == null)
            {
                throw new InvalidOperationException("invalid-request");
            }

            if (request.ContentLength64 > maxBytes)
            {
                throw new InvalidOperationException("payload-too-large");
            }

            using (var stream = request.InputStream)
            using (var ms = new MemoryStream())
            {
                var buffer = new byte[8192];
                int read;
                int total = 0;
                while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    total += read;
                    if (total > maxBytes)
                    {
                        throw new InvalidOperationException("payload-too-large");
                    }
                    ms.Write(buffer, 0, read);
                }
                return Encoding.UTF8.GetString(ms.ToArray());
            }
        }

        private static bool IsLocalRequest(HttpListenerRequest request)
        {
            try
            {
                var endpoint = request != null ? request.RemoteEndPoint : null;
                if (endpoint == null)
                {
                    return false;
                }
                return IPAddress.IsLoopback(endpoint.Address);
            }
            catch
            {
                return false;
            }
        }

        private static string QuoteArg(string value)
        {
            if (value == null)
            {
                return "\"\"";
            }
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private static bool StartUpdateProcess(string downloadUrl)
        {
            if (string.IsNullOrWhiteSpace(downloadUrl))
            {
                return false;
            }
            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string startBat = Path.Combine(baseDir, "start-agent.bat");
                string scriptPath = Path.Combine(
                    Path.GetTempPath(),
                    "pdv-local-agent-update-" + Guid.NewGuid().ToString("N") + ".ps1"
                );
                string script = @"param(
  [string]$downloadUrl,
  [string]$agentDir,
  [int]$pid,
  [string]$startBat
)
$ErrorActionPreference = 'Stop'
try {
  $tempDir = Join-Path $env:TEMP ('pdv-local-agent-update-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
  $zipPath = Join-Path $tempDir 'agent.zip'
  Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath -UseBasicParsing
  Expand-Archive -Path $zipPath -DestinationPath $tempDir -Force
  if ($pid -gt 0) { try { Stop-Process -Id $pid -Force -ErrorAction SilentlyContinue } catch {} }
  Start-Sleep -Milliseconds 700
  Get-ChildItem -Path $tempDir | Where-Object { $_.Name -ne 'agent.zip' } | ForEach-Object {
    $target = Join-Path $agentDir $_.Name
    if ($_.PSIsContainer) {
      Copy-Item $_.FullName -Destination $target -Recurse -Force
    } else {
      Copy-Item $_.FullName -Destination $target -Force
    }
  }
  if ($startBat -and (Test-Path $startBat)) {
    Start-Process -FilePath $startBat -ArgumentList '--hidden' -WorkingDirectory $agentDir
  }
} catch {
}
";
                File.WriteAllText(scriptPath, script, Encoding.UTF8);
                int pid = Process.GetCurrentProcess().Id;
                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments =
                        "-NoProfile -ExecutionPolicy Bypass -File " + QuoteArg(scriptPath) +
                        " -downloadUrl " + QuoteArg(downloadUrl) +
                        " -agentDir " + QuoteArg(baseDir) +
                        " -pid " + pid +
                        " -startBat " + QuoteArg(startBat),
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                Process.Start(psi);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static void AddCorsHeaders(HttpListenerResponse response)
        {
            response.Headers["Access-Control-Allow-Origin"] = "*";
            response.Headers["Access-Control-Allow-Headers"] = "Content-Type";
            response.Headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
        }

        private static void SendJson(HttpListenerResponse response, int statusCode, object data)
        {
            string json = Serializer.Serialize(data);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            response.StatusCode = statusCode;
            response.ContentType = "application/json; charset=utf-8";
            response.ContentLength64 = bytes.Length;
            response.OutputStream.Write(bytes, 0, bytes.Length);
        }
    }
    public class AgentConfig
    {
        public string host { get; set; }
        public int port { get; set; }
        public int printWaitMs { get; set; }
        public int queueMax { get; set; }
        public int maxCopies { get; set; }
        public int maxBodyBytes { get; set; }
        public string defaultPrinter { get; set; }
        public string codePage { get; set; }
        public string paperWidth { get; set; }
        public Dictionary<string, string> printerAliases { get; set; }

        public static AgentConfig Load(string path)
        {
            var config = new AgentConfig
            {
                host = "127.0.0.1",
                port = 17305,
                printWaitMs = 45000,
                queueMax = 50,
                maxCopies = 10,
                maxBodyBytes = 10485760,
                defaultPrinter = string.Empty,
                codePage = "cp860",
                paperWidth = "80mm",
                printerAliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            };

            if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
            {
                return config;
            }

            try
            {
                var json = File.ReadAllText(path, Encoding.UTF8);
                var serializer = new JavaScriptSerializer();
                var loaded = serializer.Deserialize<AgentConfig>(json) ?? new AgentConfig();
                if (!string.IsNullOrWhiteSpace(loaded.host))
                {
                    config.host = loaded.host.Trim();
                }
                if (loaded.port > 0)
                {
                    config.port = loaded.port;
                }
                if (loaded.queueMax > 0)
                {
                    config.queueMax = Math.Min(200, Math.Max(1, loaded.queueMax));
                }
                if (loaded.maxCopies > 0)
                {
                    config.maxCopies = Math.Min(10, Math.Max(1, loaded.maxCopies));
                }
                if (loaded.maxBodyBytes > 0)
                {
                    config.maxBodyBytes = loaded.maxBodyBytes;
                }
                if (loaded.printWaitMs > 0)
                {
                    config.printWaitMs = Math.Min(120000, Math.Max(2000, loaded.printWaitMs));
                }
                if (!string.IsNullOrWhiteSpace(loaded.defaultPrinter))
                {
                    config.defaultPrinter = loaded.defaultPrinter.Trim();
                }
                if (!string.IsNullOrWhiteSpace(loaded.codePage))
                {
                    config.codePage = loaded.codePage.Trim();
                }
                if (!string.IsNullOrWhiteSpace(loaded.paperWidth))
                {
                    config.paperWidth = loaded.paperWidth.Trim();
                }
                if (loaded.printerAliases != null)
                {
                    foreach (var entry in loaded.printerAliases)
                    {
                        if (string.IsNullOrWhiteSpace(entry.Key) || string.IsNullOrWhiteSpace(entry.Value))
                        {
                            continue;
                        }
                        config.printerAliases[entry.Key.Trim()] = entry.Value.Trim();
                    }
                }
            }
            catch
            {
                return config;
            }

            return config;
        }
    }

    public class PrintRequest
    {
        public string printerName { get; set; }
        public int copies { get; set; }
        public string jobName { get; set; }
        public ReceiptDocument document { get; set; }
    }

    public class UpdateRequest
    {
        public string downloadUrl { get; set; }
    }

    public class ReceiptDocument
    {
        public string printModel { get; set; }
        public int blankBeforeCutMm { get; set; }
        public int version { get; set; }
        public string type { get; set; }
        public string title { get; set; }
        public string variant { get; set; }
        public string paperWidth { get; set; }
        public int columns { get; set; }
        public string font { get; set; }
        public string printerType { get; set; }
        public LogoInfo logo { get; set; }
        public ReceiptMeta meta { get; set; }
        public List<ReceiptItem> items { get; set; }
        public ReceiptTotals totals { get; set; }
        public List<ReceiptPayment> payments { get; set; }
        public ReceiptCustomer customer { get; set; }
        public ReceiptDelivery delivery { get; set; }
        public ReceiptSummary summary { get; set; }
        public ReceiptSection recebimentos { get; set; }
        public ReceiptSection previsto { get; set; }
        public ReceiptSection apurado { get; set; }
        public ReceiptQrCode qrCode { get; set; }
        public List<ReceiptQrCode> qrCodes { get; set; }
        public ReceiptFooter footer { get; set; }
        public BudgetInfo budget { get; set; }
        public List<CashComparisonRow> cashComparison { get; set; }
        public string cashDifference { get; set; }
        public string closingNote { get; set; }
        public string fallbackText { get; set; }
        public List<ReceiptPrintSection> sections { get; set; }
    }

    public class ReceiptPrintSection
    {
        public string title { get; set; }
        public List<string> lines { get; set; }
        public List<ReceiptPrintServiceRow> serviceRows { get; set; }
        public string formattedTotal { get; set; }
    }

    public class ReceiptPrintServiceRow
    {
        public string label { get; set; }
        public string value { get; set; }
        public List<string> details { get; set; }
    }

    public class LogoInfo
    {
        public bool enabled { get; set; }
        public string label { get; set; }
        public string image { get; set; }
    }

    public class ReceiptMeta
    {
        public string store { get; set; }
        public string legalName { get; set; }
        public string address { get; set; }
        public string cnpj { get; set; }
        public string stateRegistration { get; set; }
        public string municipalRegistration { get; set; }
        public string phone { get; set; }
        public string pdv { get; set; }
        public string saleCode { get; set; }
        public string operatorName { get; set; }
        public string sellerName { get; set; }
        public string date { get; set; }
        public string openedAt { get; set; }
        public string closedAt { get; set; }
        public string budgetCode { get; set; }
        public string validUntil { get; set; }
        public string @operator { get; set; }
        public string fiscalNumber { get; set; }
        public string fiscalSerie { get; set; }
        public string accessKey { get; set; }
        public string protocol { get; set; }
        public string environment { get; set; }
        public string consultaUrl { get; set; }
        public bool contingency { get; set; }
        public string contingencyDeadline { get; set; }
    }

    public class ReceiptItem
    {
        public string index { get; set; }
        public string name { get; set; }
        public string code { get; set; }
        public string quantity { get; set; }
        public string unitPrice { get; set; }
        public string total { get; set; }
        public string discount { get; set; }
        public double discountValue { get; set; }
        public string addition { get; set; }
        public double additionValue { get; set; }
    }

    public class ReceiptTotals
    {
        public string subtotal { get; set; }
        public string discount { get; set; }
        public double discountValue { get; set; }
        public string addition { get; set; }
        public double additionValue { get; set; }
        public string total { get; set; }
        public string paid { get; set; }
        public string change { get; set; }
        public double changeValue { get; set; }
        public List<ReceiptPromotion> promotions { get; set; }
    }

    public class ReceiptPromotion
    {
        public string label { get; set; }
        public string value { get; set; }
        public double amount { get; set; }
    }

    public class ReceiptPayment
    {
        public string label { get; set; }
        public string value { get; set; }
        public double amount { get; set; }
    }

    public class ReceiptCustomer
    {
        public string name { get; set; }
        public string document { get; set; }
        public string contact { get; set; }
        public string celular { get; set; }
        public string telefone { get; set; }
        public string celular2 { get; set; }
        public string telefone2 { get; set; }
        public string address { get; set; }
        public string pet { get; set; }
    }

    public class ReceiptDelivery
    {
        public string label { get; set; }
        public string address { get; set; }
        public string cep { get; set; }
        public string logradouro { get; set; }
        public string numero { get; set; }
        public string complemento { get; set; }
        public string bairro { get; set; }
        public string cidade { get; set; }
        public string uf { get; set; }
        public string type { get; set; }
        public string scheduledAt { get; set; }
        public string courier { get; set; }
        public string notes { get; set; }
    }

    public class ReceiptValue
    {
        public double value { get; set; }
        public string formatted { get; set; }
    }

    public class ReceiptSummary
    {
        public ReceiptValue abertura { get; set; }
        public ReceiptValue recebido { get; set; }
        public ReceiptValue recebimentosCliente { get; set; }
        public ReceiptValue saldo { get; set; }
    }

    public class ReceiptRow
    {
        public string label { get; set; }
        public string value { get; set; }
        public double amount { get; set; }
    }

    public class CashComparisonRow
    {
        public string label { get; set; }
        public string expected { get; set; }
        public string counted { get; set; }
    }

    public class ReceiptSection
    {
        public List<ReceiptRow> items { get; set; }
        public double total { get; set; }
        public string formattedTotal { get; set; }
    }

    public class ReceiptQrCode
    {
        public string label { get; set; }
        public string issuerName { get; set; }
        public string issuerCnpj { get; set; }
        public ReceiptApproximateTaxes approximateTaxes { get; set; }
        public string number { get; set; }
        public string series { get; set; }
        public string accessKey { get; set; }
        public string protocol { get; set; }
        public string verificationCode { get; set; }
        public string total { get; set; }
        public string environment { get; set; }
        public string payload { get; set; }
        public string image { get; set; }
        public int moduleSize { get; set; }
        public string errorCorrection { get; set; }
    }

    public class ReceiptApproximateTaxes
    {
        public string mode { get; set; }
        public double? federal { get; set; }
        public double? state { get; set; }
        public double? municipal { get; set; }
        public double total { get; set; }
        public string source { get; set; }
        public string version { get; set; }
        public string referenceCode { get; set; }
        public string validFrom { get; set; }
        public string validUntil { get; set; }
    }

    public class ReceiptFooter
    {
        public List<string> lines { get; set; }
    }

    public class BudgetInfo
    {
        public string code { get; set; }
        public int validityDays { get; set; }
        public string validUntil { get; set; }
        public string status { get; set; }
    }

    public class PrintJob
    {
        public string Id { get; set; }
        public string Name { get; set; }
        public string PrinterName { get; set; }
        public int Copies { get; set; }
        public ReceiptDocument Document { get; set; }
        public DateTime CreatedAt { get; set; }
        public DateTime? StartedAt { get; set; }
        public DateTime? CompletedAt { get; set; }
        public string Status { get; set; }
        public string Error { get; set; }

        public object ToResponse()
        {
            return new
            {
                id = Id,
                name = Name,
                printerName = PrinterName,
                copies = Copies,
                status = Status,
                createdAt = CreatedAt,
                startedAt = StartedAt,
                completedAt = CompletedAt,
                error = Error
            };
        }
    }
    public class ReceiptRenderer
    {
        private int Width;
        private int RightColumnWidth;
        private readonly Encoding Encoding;
        private readonly CodePageInfo CodePage;
        private readonly List<byte> Buffer = new List<byte>();
        private FontMode PreferredFont;

        private enum FontMode : byte { A = 0, B = 1 }

        private struct DanfeItemLayout
        {
            public int CodeWidth;
            public int DescWidth;
            public int QtyWidth;
            public int UnitWidth;
            public int UnitPriceWidth;
            public int TotalWidth;
        }

        public ReceiptRenderer(string paperWidth, CodePageInfo codePage)
        {
            ApplyPaperWidthDefaults(paperWidth);
            CodePage = codePage ?? CodePageInfo.Resolve("cp860");
            Encoding = Encoding.GetEncoding(CodePage.DotNetCodePage);
        }

        public byte[] Render(ReceiptDocument doc)
        {
            BoldLarge = doc != null && string.Equals(doc.printModel, "bold-large", StringComparison.Ordinal);
            BlankBeforeCutMm = doc == null ? 0 : Math.Max(0, Math.Min(50, doc.blankBeforeCutMm));
            ApplyDocumentOverrides(doc);
            Initialize();
            if (doc == null)
            {
                AddLine("Documento vazio");
                return Finish();
            }

            var type = (doc.type ?? string.Empty).Trim().ToLowerInvariant();
            var variant = (doc.variant ?? string.Empty).Trim().ToLowerInvariant();
            if (type == "orcamento" || type == "fechamento" || type == "agenda_entrega")
            {
                using (var bitmap = RasterReceiptBuilder.Build(doc, string.Equals(doc.paperWidth, "58mm", StringComparison.OrdinalIgnoreCase) ? 384 : 576))
                {
                    PrintRasterImage(bitmap);
                }
                return Finish();
            }
            if (type == "nfce" || type == "danfe" || variant.Contains("nfce") || variant.Contains("danfe"))
            {
                RenderMatricialFiscalCoupon(doc);
                return Finish();
            }
            if ((type == "venda" || type == "delivery") && (variant == "matricial" || variant.Contains("matricial")))
            {
                RenderMatricialCoupon(doc);
                return Finish();
            }
            if (type == "agenda_comissoes")
            {
                RenderAgendaComissoes(doc);
            }
            else
            {
                RenderSale(doc);
            }

            return Finish();
        }

        public byte[] RenderPreviewPng(ReceiptDocument doc)
        {
            int previewWidth = string.Equals(doc != null ? doc.paperWidth : null, "58mm", StringComparison.OrdinalIgnoreCase)
                ? 384
                : 576;
            using (var bitmap = RasterReceiptBuilder.Build(doc, previewWidth))
            using (var stream = new MemoryStream())
            {
                int blank = doc == null ? 0 : Math.Max(0, Math.Min(50, doc.blankBeforeCutMm)) * 8;
                if (blank == 0) bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                else using (var preview = new Bitmap(bitmap.Width, bitmap.Height + blank))
                {
                    using (var graphics = Graphics.FromImage(preview))
                    {
                        graphics.Clear(Color.White);
                        graphics.DrawImageUnscaled(bitmap, 0, 0);
                    }
                    preview.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                }
                return stream.ToArray();
            }
        }

        private void Initialize()
        {
            AppendBytes(new byte[] { 0x1B, 0x40 });
            AppendBytes(new byte[] { 0x1B, 0x74, (byte)CodePage.EscPosCode });
            SetAlign(TextAlign.Left);
            SetFont(PreferredFont);
            if (BoldLarge)
            {
                SetBold(true);
                SetTextSize(1, 2);
                // 48-dot font A at double height, plus a clear line gap.
                AppendBytes(new byte[] { 0x1B, 0x33, 54 });
            }
        }

        private bool BoldLarge;
        private int BlankBeforeCutMm;

        private void ApplyPaperWidthDefaults(string paperWidth)
        {
            if (string.Equals(paperWidth, "58mm", StringComparison.OrdinalIgnoreCase))
            {
                Width = 42;
                PreferredFont = FontMode.B;
            }
            else
            {
                Width = 48;
                PreferredFont = FontMode.A;
            }
            RightColumnWidth = Width >= 48 ? 12 : 10;
        }

        private void ApplyDocumentOverrides(ReceiptDocument doc)
        {
            if (doc == null)
            {
                return;
            }

            if (doc.columns > 0)
            {
                int columns = Math.Max(32, Math.Min(80, doc.columns));
                Width = columns;
                if (Width >= 64)
                {
                    RightColumnWidth = 14;
                }
                else if (Width >= 48)
                {
                    RightColumnWidth = 12;
                }
                else
                {
                    RightColumnWidth = 10;
                }
                if (string.IsNullOrWhiteSpace(doc.font))
                {
                    PreferredFont = Width > 48 ? FontMode.B : (Width <= 42 ? FontMode.B : FontMode.A);
                }
            }

            if (!string.IsNullOrWhiteSpace(doc.font))
            {
                if (string.Equals(doc.font, "b", StringComparison.OrdinalIgnoreCase))
                {
                    PreferredFont = FontMode.B;
                }
                else if (string.Equals(doc.font, "a", StringComparison.OrdinalIgnoreCase))
                {
                    PreferredFont = FontMode.A;
                }
            }

            ApplyPrinterProfile(doc);
            if (BoldLarge)
            {
                // Height grows instead of character width, so the original
                // item, amount and fiscal columns still fit the same roll.
                Width = string.Equals(doc.paperWidth, "58mm", StringComparison.OrdinalIgnoreCase) ? 32 : 48;
                PreferredFont = FontMode.A;
                RightColumnWidth = Width >= 48 ? 12 : 10;
            }
        }

        private void ApplyPrinterProfile(ReceiptDocument doc)
        {
            if (doc == null)
            {
                return;
            }

            string type = (doc.printerType ?? string.Empty).Trim().ToLowerInvariant();
            if (doc.qrCode == null)
            {
                return;
            }

            if (doc.qrCode.moduleSize <= 0)
            {
                if (type == "elgin")
                {
                    doc.qrCode.moduleSize = Width <= 42 ? 4 : 5;
                }
                else if (type == "bematech")
                {
                    doc.qrCode.moduleSize = Width <= 42 ? 3 : 4;
                }
            }

            if (string.IsNullOrWhiteSpace(doc.qrCode.errorCorrection))
            {
                if (type == "elgin")
                {
                    doc.qrCode.errorCorrection = "M";
                }
                else if (type == "bematech")
                {
                    doc.qrCode.errorCorrection = "L";
                }
            }
        }

        private byte[] Finish()
        {
            FeedLines(3);
            // ESC J uses vertical dots on the supported 203 dpi thermal agents.
            for (int remaining = BlankBeforeCutMm * 8; remaining > 0; remaining -= 255)
                AppendBytes(new byte[] { 0x1B, 0x4A, (byte)Math.Min(255, remaining) });
            Cut();
            return Buffer.ToArray();
        }

        private void RenderSale(ReceiptDocument doc)
        {
            var meta = doc.meta;
            string storeName = meta != null ? meta.store : string.Empty;
            string title = doc.title ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(storeName))
            {
                AddLineCentered(storeName, true, 2, 2);
                if (!string.IsNullOrWhiteSpace(title))
                {
                    AddLineCentered(title.ToUpperInvariant(), true);
                }
            }
            else
            {
                AddLineCentered(title.ToUpperInvariant(), true, 2, 2);
            }
            PrintLogoLabel(doc.logo);
            AddSeparator('-');

            string pdv = meta != null ? meta.pdv : string.Empty;
            string saleCode = meta != null ? meta.saleCode : string.Empty;
            string date = meta != null ? meta.date : string.Empty;
            PrintMetaPair("PDV", pdv, "Venda", saleCode);
            if (meta != null) PrintMetaLine("Vendedor", meta.sellerName);
            PrintMetaLine("Data", date);

            RenderSaleBody(doc);
        }

        private void RenderBudget(ReceiptDocument doc)
        {
            var meta = doc.meta;
            var budget = doc.budget;
            string storeName = meta != null ? meta.store : string.Empty;
            string title = doc.title ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(storeName))
            {
                AddLineCentered(storeName, true, 2, 2);
                if (!string.IsNullOrWhiteSpace(title))
                {
                    AddLineCentered(title.ToUpperInvariant(), true);
                }
            }
            else
            {
                AddLineCentered(title.ToUpperInvariant(), true, 2, 2);
            }
            PrintLogoLabel(doc.logo);
            AddSeparator('-');

            string code = budget != null ? budget.code : (meta != null ? meta.budgetCode : string.Empty);
            string validity = budget != null ? budget.validUntil : (meta != null ? meta.validUntil : string.Empty);
            string status = budget != null ? budget.status : string.Empty;
            string pdv = meta != null ? meta.pdv : string.Empty;
            string date = meta != null ? meta.date : string.Empty;
            if (string.Equals(doc.title, "Comanda", StringComparison.OrdinalIgnoreCase))
                AddLineCentered("CODIGO DA COMANDA: " + code, true);
            else
                PrintMetaPair("Orcamento", code, "Validade", validity);
            PrintMetaPair("Status", status, "PDV", pdv);
            if (meta != null) PrintMetaLine("Vendedor", meta.sellerName);
            PrintMetaLine("Data", date);

            RenderSaleBody(doc);
        }

        private void RenderMatricialCoupon(ReceiptDocument doc)
        {
            using (var bitmap = RasterReceiptBuilder.Build(doc, string.Equals(doc.paperWidth, "58mm", StringComparison.OrdinalIgnoreCase) ? 384 : 576))
            {
                PrintRasterImage(bitmap);
            }
            if (doc.qrCodes != null) foreach (ReceiptQrCode code in doc.qrCodes)
            {
                if (HasQr(code) && !HasUsableQrImage(code)) { AddLineCentered(code.label ?? "DOCUMENTO FISCAL", true); PrintQrCodeDanfe(code); }
            }
        }

        private void RenderMatricialFiscalCoupon(ReceiptDocument doc)
        {
            using (var bitmap = RasterReceiptBuilder.Build(doc, string.Equals(doc.paperWidth, "58mm", StringComparison.OrdinalIgnoreCase) ? 384 : 576))
            {
                PrintRasterImage(bitmap);
            }
            if (HasQr(doc.qrCode) && !HasUsableQrImage(doc.qrCode))
            {
                FeedLines(1);
                AddLineCentered("CONSULTE A NFC-e PELO QR CODE", true);
                PrintQrCodeDanfe(doc.qrCode);
            }
        }

        private bool HasUsableQrImage(ReceiptQrCode qrCode)
        {
            return qrCode != null && TryDecodeBase64(qrCode.image) != null;
        }

        private void RenderMatricialCouponText(ReceiptDocument doc)
        {
            var meta = doc.meta;
            var totals = doc.totals;
            int rightWidth = Width >= 60 ? 14 : (Width >= 48 ? 12 : 10);
            string storeName = meta != null ? meta.store : string.Empty;
            string legalName = meta != null ? meta.legalName : string.Empty;
            string address = meta != null ? meta.address : string.Empty;
            string cnpj = meta != null ? meta.cnpj : string.Empty;
            string stateRegistration = meta != null ? meta.stateRegistration : string.Empty;
            string municipalRegistration = meta != null ? meta.municipalRegistration : string.Empty;
            string saleCode = meta != null ? meta.saleCode : string.Empty;
            string pdv = meta != null ? meta.pdv : string.Empty;
            string date = meta != null ? meta.date : string.Empty;

            if (!string.IsNullOrWhiteSpace(storeName))
            {
                AddLineCentered(storeName.ToUpperInvariant(), true, 2, 2);
            }
            if (!string.IsNullOrWhiteSpace(legalName) &&
                !string.Equals(storeName, legalName, StringComparison.OrdinalIgnoreCase))
            {
                AddLineCentered(legalName, false);
            }
            if (!string.IsNullOrWhiteSpace(address))
            {
                foreach (var line in WrapText(address, Width)) AddLineCentered(line, false);
            }
            var registrations = new List<string>();
            if (!string.IsNullOrWhiteSpace(cnpj)) registrations.Add("CNPJ: " + cnpj);
            if (!string.IsNullOrWhiteSpace(stateRegistration)) registrations.Add("IE: " + stateRegistration);
            if (!string.IsNullOrWhiteSpace(municipalRegistration)) registrations.Add("IM: " + municipalRegistration);
            if (registrations.Count > 0)
            {
                foreach (var line in WrapText(string.Join("  ", registrations), Width)) AddLineCentered(line, false);
            }

            AddSeparator('-');
            AddLineCentered("EXTRATO " + (string.IsNullOrWhiteSpace(saleCode) ? "VENDA" : saleCode), true);
            AddLineCentered("CUPOM NAO FISCAL", true);
            AddSeparator('-');

            PrintDanfeItems(doc.items);
            AddSeparator('-');
            AddLine(FormatColumnsCustom("Total bruto", totals != null ? totals.subtotal : string.Empty, rightWidth));
            if (totals != null && totals.discountValue > 0)
            {
                AddLine(FormatColumnsCustom("Desconto", totals.discount, rightWidth));
            }
            if (totals != null && totals.additionValue > 0)
            {
                AddLine(FormatColumnsCustom("Acrescimo", totals.addition, rightWidth));
            }
            SetBold(true);
            AddLine(FormatColumnsCustom("TOTAL R$", totals != null ? StripCurrencyPrefix(totals.total) : string.Empty, rightWidth));
            SetBold(false);

            if (doc.payments != null)
            {
                foreach (var payment in doc.payments)
                {
                    if (payment == null) continue;
                    AddLine(FormatColumnsCustom(payment.label ?? "Pagamento", payment.value ?? string.Empty, rightWidth));
                }
            }
            if (totals != null && totals.changeValue > 0)
            {
                AddLine(FormatColumnsCustom("Troco", totals.change, rightWidth));
            }

            if (doc.customer != null &&
                (!string.IsNullOrWhiteSpace(doc.customer.document) ||
                 (!string.IsNullOrWhiteSpace(doc.customer.name) &&
                  !string.Equals(doc.customer.name, "Consumidor final", StringComparison.OrdinalIgnoreCase))))
            {
                AddSeparator('-');
                PrintMetaLine("Cliente", doc.customer.name);
                PrintMetaLine("Documento", doc.customer.document);
            }

            AddSeparator('-');
            PrintMetaLine("PDV", pdv);
            if (meta != null) PrintMetaLine("Vendedor", meta.sellerName);
            AddLineCentered(date, false);
            if (!string.IsNullOrWhiteSpace(saleCode))
            {
                AddLineCentered(saleCode, true);
                PrintCode128(saleCode);
            }
            if (HasQr(doc.qrCode))
            {
                PrintQrCodeDanfe(doc.qrCode);
            }
            AddLineCentered("DOCUMENTO SEM VALOR FISCAL", false);
        }

        private string StripCurrencyPrefix(string value)
        {
            string text = (value ?? string.Empty).Trim();
            return text.StartsWith("R$", StringComparison.OrdinalIgnoreCase)
                ? text.Substring(2).Trim()
                : text;
        }

        private void PrintCode128(string value)
        {
            string text = (value ?? string.Empty).Trim();
            if (text.Length == 0) return;
            if (text.Length > 80) text = text.Substring(0, 80);
            byte[] data = Encoding.GetBytes("{B" + text);
            if (data.Length > 255) return;
            SetAlign(TextAlign.Center);
            AppendBytes(new byte[] { 0x1D, 0x48, 0x00 });
            AppendBytes(new byte[] { 0x1D, 0x68, 0x38 });
            AppendBytes(new byte[] { 0x1D, 0x77, 0x02 });
            AppendBytes(new byte[] { 0x1D, 0x6B, 0x49, (byte)data.Length });
            AppendBytes(data);
            FeedLines(1);
            SetAlign(TextAlign.Left);
        }

        private void RenderDanfeNfce(ReceiptDocument doc, bool isFiscal)
        {
            var meta = doc.meta;
            var totals = doc.totals;
            int rightWidth = Width >= 64 ? 14 : (Width >= 48 ? 12 : 10);
            string consultaUrl = meta != null ? meta.consultaUrl : string.Empty;
            string accessKey = meta != null ? meta.accessKey : string.Empty;
            string fiscalNumber = meta != null ? meta.fiscalNumber : string.Empty;
            string fiscalSerie = meta != null ? meta.fiscalSerie : string.Empty;
            string protocol = meta != null ? meta.protocol : string.Empty;
            string environment = meta != null ? meta.environment : string.Empty;

            string storeName = meta != null ? meta.store : string.Empty;
            if (!string.IsNullOrWhiteSpace(storeName))
            {
                AddLineCentered(storeName.ToUpperInvariant(), true);
            }

            if (doc.logo != null && !string.IsNullOrWhiteSpace(doc.logo.label))
            {
                if (!isFiscal && IsPlaceholderLabel(doc.logo.label))
                {
                    // skip placeholder for matricial
                }
                else
                {
                string raw = doc.logo.label.Replace('\r', '\n');
                string[] lines = raw.Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries);
                if (lines.Length == 1 && raw.IndexOf('|') >= 0)
                {
                    lines = raw.Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries);
                }
                foreach (var line in lines)
                {
                    string trimmed = line.Trim();
                    if (trimmed.Length > 0)
                    {
                        AddLineCentered(trimmed.ToUpperInvariant(), false);
                    }
                }
                }
            }

            AddSeparator('-');
            if (isFiscal)
            {
                AddLineCentered("DANFE NFC-e - Documento Auxiliar", true);
                AddLineCentered("da Nota Fiscal Eletronica para", false);
                AddLineCentered("Consumidor Final", false);
                if (Width <= 42)
                {
                    AddLineCentered("Nao permite aproveitamento de credito de ICMS", false);
                }
            }
            else
            {
                AddLineCentered("COMPROVANTE DE VENDA", true);
                AddLineCentered("DOCUMENTO NAO FISCAL", false);
            }

            AddSeparator('-');
            AddLineCentered("DETALHE DA VENDA", true);
            AddSeparator('-');
            PrintDanfeItems(doc.items);

            AddLine(FormatColumnsCustom("QTD. TOTAL DE ITENS", (doc.items != null ? doc.items.Count : 0).ToString(), rightWidth));
            if (totals != null)
            {
                if (!string.IsNullOrWhiteSpace(totals.subtotal))
                {
                    AddLine(FormatColumnsCustom("VALOR DOS PRODUTOS", totals.subtotal, rightWidth));
                }
                bool discountPrinted = false;
                if ((totals.discountValue > 0 || !string.IsNullOrWhiteSpace(totals.discount)))
                {
                    string discountValue = !string.IsNullOrWhiteSpace(totals.discount)
                        ? totals.discount
                        : FormatCurrency(totals.discountValue);
                    AddLine(FormatColumnsCustom("DESCONTO", discountValue, rightWidth));
                    discountPrinted = true;
                }

                var promoLines = new List<string>();
                double promoTotal = 0;
                if (totals.promotions != null)
                {
                    foreach (var promo in totals.promotions)
                    {
                        if (promo == null)
                        {
                            continue;
                        }
                        string label = (promo.label ?? string.Empty).Trim();
                        if (string.IsNullOrWhiteSpace(label))
                        {
                            label = "DESCONTO";
                        }
                        string value = (promo.value ?? string.Empty).Trim();
                        if (string.IsNullOrWhiteSpace(value) && promo.amount > 0)
                        {
                            value = FormatCurrency(promo.amount);
                        }
                        if (string.IsNullOrWhiteSpace(value))
                        {
                            continue;
                        }
                        if (promo.amount > 0)
                        {
                            promoTotal += promo.amount;
                        }
                        promoLines.Add(FormatColumnsCustom(label.ToUpperInvariant(), value, rightWidth));
                    }
                }
                if (!discountPrinted && promoTotal > 0)
                {
                    AddLine(FormatColumnsCustom("DESCONTO", FormatCurrency(promoTotal), rightWidth));
                    discountPrinted = true;
                }
                foreach (var line in promoLines)
                {
                    AddLine(line);
                }
                if (totals.additionValue > 0 && !string.IsNullOrWhiteSpace(totals.addition))
                {
                    AddLine(FormatColumnsCustom("OUTRAS DESPESAS", totals.addition, rightWidth));
                }
                if (!string.IsNullOrWhiteSpace(totals.total))
                {
                    SetBold(true);
                    AddLine(FormatColumnsCustom("VALOR TOTAL R$", totals.total, rightWidth));
                    SetBold(false);
                }
            }

            AddSeparator('-');
            AddLine(FormatColumnsCustom("FORMAS DE PAGAMENTO", "Valor Pago", rightWidth));
            if (doc.payments != null)
            {
                foreach (var payment in doc.payments)
                {
                    if (payment == null) continue;
                    string label = payment.label ?? string.Empty;
                    string value = payment.value ?? string.Empty;
                    if (label.Length == 0 && value.Length == 0) continue;
                    AddLine(FormatColumnsCustom(label, value, rightWidth));
                }
            }

            AddSeparator('-');
            if (isFiscal)
            {
                bool hasAccessBlock = false;
                if (!string.IsNullOrWhiteSpace(consultaUrl))
                {
                    AddLineCentered("Consulta pela chave de acesso em:", false);
                    foreach (var line in WrapText(consultaUrl, Width))
                    {
                        AddLineCentered(line, false);
                    }
                    hasAccessBlock = true;
                }
                if (!string.IsNullOrWhiteSpace(accessKey))
                {
                    AddLineCentered("CHAVE DE ACESSO", true);
                    string formattedKey = FormatAccessKey(accessKey);
                    foreach (var line in WrapText(formattedKey, Width))
                    {
                        AddLineCentered(line, false);
                    }
                    hasAccessBlock = true;
                }
                if (hasAccessBlock)
                {
                    AddSeparator('-');
                }
            }
            AddLineCentered("CONSUMIDOR", true);
            if (doc.customer != null)
            {
                if (!string.IsNullOrWhiteSpace(doc.customer.name))
                {
                    AddLineCentered(("NOME: " + doc.customer.name).ToUpperInvariant(), false);
                }
                if (!string.IsNullOrWhiteSpace(doc.customer.document))
                {
                    AddLineCentered(("CONSUMIDOR: " + doc.customer.document).ToUpperInvariant(), false);
                }
                PrintCustomerPhonesCenteredCompact(doc.customer);
                if (!string.IsNullOrWhiteSpace(doc.customer.address))
                {
                    string upperAddress = doc.customer.address.ToUpperInvariant();
                    foreach (var line in WrapText(upperAddress, Width))
                    {
                        AddLineCentered(line, false);
                    }
                }
            }

            AddSeparator('-');
            string date = meta != null ? meta.date : string.Empty;
            if (!string.IsNullOrWhiteSpace(date))
            {
                AddLineCentered(date + " - Via Consumidor", false);
            }
            if (isFiscal)
            {
                if (!string.IsNullOrWhiteSpace(fiscalNumber) || !string.IsNullOrWhiteSpace(fiscalSerie))
                {
                    string numberLine = string.Format("No {0} Serie {1}", fiscalNumber, fiscalSerie).Trim();
                    AddLineCentered(numberLine, true);
                }
                if (!string.IsNullOrWhiteSpace(protocol))
                {
                    AddLineCentered("PROTOCOLO DE AUTORIZACAO", true);
                    AddLineCentered(protocol, false);
                }
            }

            if (HasQr(doc.qrCode))
            {
                AddSeparator('-');
                AddLineCentered("Consulta via leitor de QR Code", false);
                PrintQrCodeDanfe(doc.qrCode);
            }
            if (isFiscal &&
                !string.IsNullOrWhiteSpace(environment) &&
                environment.IndexOf("homolog", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                AddLineCentered("NFC-e EMITIDA PARA TESTE DE IMPRESSAO", true);
            }

            if (doc.footer != null && doc.footer.lines != null)
            {
                AddSeparator('-');
                foreach (var line in doc.footer.lines)
                {
                    AddLineCentered(line, false);
                }
            }
        }

        private void PrintDanfeItems(List<ReceiptItem> items)
        {
            if (items == null || items.Count == 0)
            {
                AddLine("SEM ITENS.");
                return;
            }

            var layout = ResolveDanfeItemLayout();
            AddLine(BuildDanfeItemHeader(layout));
            AddSeparator('-');
            foreach (var item in items)
            {
                PrintDanfeItemLine(item, layout);
            }
        }

        private DanfeItemLayout ResolveDanfeItemLayout()
        {
            var layout = new DanfeItemLayout();
            if (Width >= 48)
            {
                layout.CodeWidth = 6;
                layout.QtyWidth = 5;
                layout.UnitWidth = 2;
                layout.UnitPriceWidth = 7;
                layout.TotalWidth = 8;
            }
            else
            {
                layout.CodeWidth = Width <= 32 ? 5 : 6;
                layout.QtyWidth = Width <= 32 ? 3 : 5;
                layout.UnitWidth = 2;
                layout.UnitPriceWidth = Width <= 32 ? 5 : 6;
                layout.TotalWidth = Width <= 32 ? 5 : 6;
            }
            int fixedWidth = layout.CodeWidth + layout.QtyWidth + layout.UnitWidth +
                layout.UnitPriceWidth + layout.TotalWidth + 5;
            layout.DescWidth = Math.Max(1, Width - fixedWidth);
            return layout;
        }

        private void PrintDanfeItemLine(ReceiptItem item, DanfeItemLayout layout)
        {
            if (item == null)
            {
                return;
            }

            string code = (item.code ?? string.Empty).Trim();
            if (!BoldLarge && code.Length > layout.CodeWidth) code = code.Substring(0, layout.CodeWidth);
            string desc = (item.name ?? string.Empty).Trim();
            string descMain = desc.Length > layout.DescWidth ? desc.Substring(0, layout.DescWidth) : desc;
            string qty = (item.quantity ?? string.Empty).Trim();
            string unit = "UN";
            string unitPrice = (item.unitPrice ?? string.Empty).Trim();
            if (!string.IsNullOrWhiteSpace(unitPrice))
            {
                unitPrice = "X " + unitPrice;
            }
            string total = (item.total ?? string.Empty).Trim();

            if (BoldLarge && (code.Length > layout.CodeWidth || qty.Length > layout.QtyWidth || unitPrice.Length > layout.UnitPriceWidth || total.Length > layout.TotalWidth))
            {
                AddLine(string.Join(" ", new[] { code, desc }).Trim());
                AddLine(FormatColumns("Qtd " + qty + " " + unit + " " + unitPrice, total));
            }
            else
            {

            string qtyField = qty.Length > layout.QtyWidth ? qty.Substring(0, layout.QtyWidth) : qty.PadLeft(layout.QtyWidth);
            string unitField = unit.Length > layout.UnitWidth ? unit.Substring(0, layout.UnitWidth) : unit.PadRight(layout.UnitWidth);
            string unitPriceField = unitPrice.Length > layout.UnitPriceWidth
                ? unitPrice.Substring(0, layout.UnitPriceWidth)
                : unitPrice.PadLeft(layout.UnitPriceWidth);
            string totalField = total.Length > layout.TotalWidth
                ? total.Substring(0, layout.TotalWidth)
                : total.PadLeft(layout.TotalWidth);

            string line =
                code.PadRight(layout.CodeWidth) + " " +
                descMain.PadRight(layout.DescWidth) + " " +
                qtyField + " " +
                unitField + " " +
                unitPriceField + " " +
                totalField;
            AddLine(line);

            if (desc.Length > layout.DescWidth)
            {
                string rest = desc.Substring(layout.DescWidth).Trim();
                if (!string.IsNullOrWhiteSpace(rest))
                {
                    int indent = layout.CodeWidth + 1;
                    int wrapWidth = Math.Max(1, Width - indent);
                    foreach (var extra in WrapText(rest, wrapWidth))
                    {
                        AddLine(new string(' ', indent) + extra);
                    }
                }
            }

            }
            if (item.discountValue > 0 || !string.IsNullOrWhiteSpace(item.discount))
            {
                string discountLine = !string.IsNullOrWhiteSpace(item.discount)
                    ? item.discount.Trim()
                    : FormatCurrency(item.discountValue);
                AddLine(new string(' ', Math.Max(0, layout.CodeWidth + 1)) + "Desc. item: - " + discountLine);
            }
            if (item.additionValue > 0 || !string.IsNullOrWhiteSpace(item.addition))
            {
                string additionLine = !string.IsNullOrWhiteSpace(item.addition)
                    ? item.addition.Trim()
                    : FormatCurrency(item.additionValue);
                AddLine(new string(' ', Math.Max(0, layout.CodeWidth + 1)) + "Acresc. item: + " + additionLine);
            }
        }

        private void RenderSaleBody(ReceiptDocument doc)
        {
            var totals = doc.totals;
            if (doc.customer != null)
            {
                PrintSubsectionTitle("Cliente");
                AddLine("Nome: " + doc.customer.name);
                PrintMetaLine("Documento", doc.customer.document);
                if (!IsPhoneDuplicateOfCustomerPhones(doc.customer.contact, doc.customer))
                {
                    PrintMetaLine("Contato", doc.customer.contact);
                }
                PrintCustomerPhonesCompact(doc.customer);
                PrintMetaLine("Endereco", doc.customer.address);
                PrintMetaLine("Pet", doc.customer.pet);
            }

            if (doc.delivery != null)
            {
                PrintSubsectionTitle("Entrega");
                PrintMetaLine("Destino", doc.delivery.label);
                PrintMetaLine("Endereco", doc.delivery.address);
            }

            PrintSectionTitle("Itens");
            if (doc.items == null || doc.items.Count == 0)
            {
                AddLine("Nenhum item informado.");
            }
            else
            {
                AddLine(FormatColumns("Descricao", "Total"));
                AddSeparator('-');
                foreach (var item in doc.items)
                {
                    PrintItemLine(item);
                }
            }

            PrintSectionTitle("Totais");
            PrintValueLine("Subtotal", totals != null ? totals.subtotal : string.Empty);
            if (totals != null && totals.discountValue > 0)
            {
                PrintValueLine("Descontos", totals.discount);
            }
            if (totals != null && totals.promotions != null)
            {
                foreach (var promo in totals.promotions)
                {
                    PrintValueLine(promo.label, promo.value);
                }
            }
            if (totals != null && totals.additionValue > 0)
            {
                PrintValueLine("Acrescimos", totals.addition);
            }
            PrintEmphasisLine("TOTAL", totals != null ? totals.total : string.Empty);
            PrintValueLine("Pago", totals != null ? totals.paid : string.Empty);
            if (totals != null && totals.changeValue > 0)
            {
                PrintValueLine("Troco", totals.change);
            }

            PrintSectionTitle("Pagamentos");
            if (doc.payments == null || doc.payments.Count == 0)
            {
                AddLine("Nenhum pagamento registrado.");
            }
            else
            {
                foreach (var payment in doc.payments)
                {
                    PrintValueLine(payment.label, payment.value);
                }
            }

            PrintQrCode(doc.qrCode);

            if (doc.footer != null && doc.footer.lines != null)
            {
                AddSeparator('-');
                foreach (var line in doc.footer.lines)
                {
                    AddLineCentered(line, false);
                }
            }
        }
        private void RenderAgendaComissoes(ReceiptDocument doc)
        {
            int pixelWidth = string.Equals(doc != null ? doc.paperWidth : null, "58mm", StringComparison.OrdinalIgnoreCase)
                ? 384
                : 576;
            using (var bitmap = RasterReceiptBuilder.Build(doc, pixelWidth))
            {
                PrintRasterImage(bitmap);
            }
        }

        private void RenderFechamento(ReceiptDocument doc)
        {
            var meta = doc.meta;
            var summary = doc.summary;
            string storeName = meta != null ? meta.store : string.Empty;
            string title = doc.title ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(storeName))
            {
                AddLineCentered(storeName, true, 2, 2);
                if (!string.IsNullOrWhiteSpace(title))
                {
                    AddLineCentered(title.ToUpperInvariant(), true);
                }
            }
            else
            {
                AddLineCentered(title.ToUpperInvariant(), true, 2, 2);
            }
            PrintLogoLabel(doc.logo);
            AddSeparator('-');

            var periodo = string.Empty;
            if (!string.IsNullOrWhiteSpace(meta != null ? meta.openedAt : string.Empty) ||
                !string.IsNullOrWhiteSpace(meta != null ? meta.closedAt : string.Empty))
            {
                periodo = string.Format("{0} -> {1}", meta != null ? meta.openedAt : string.Empty, meta != null ? meta.closedAt : string.Empty).Trim();
            }
            PrintMetaPair("PDV", meta != null ? meta.pdv : string.Empty, "Periodo", periodo);

            PrintSectionTitle("Resumo");
            PrintValueLine("Abertura", summary != null && summary.abertura != null ? summary.abertura.formatted : string.Empty);
            PrintValueLine("Recebido", summary != null && summary.recebido != null ? summary.recebido.formatted : string.Empty);
            PrintValueLine("Recebimentos cliente", summary != null && summary.recebimentosCliente != null ? summary.recebimentosCliente.formatted : string.Empty);
            PrintValueLine("Saldo", summary != null && summary.saldo != null ? summary.saldo.formatted : string.Empty);

            PrintSectionTitle("Recebimentos");
            RenderSection(doc.recebimentos, "Total recebido");

            PrintSectionTitle("Fechamento previsto");
            RenderSection(doc.previsto, "Total previsto");

            PrintSectionTitle("Fechamento apurado");
            RenderSection(doc.apurado, "Total apurado");
        }

        private void RenderSection(ReceiptSection section, string totalLabel)
        {
            if (section == null || section.items == null || section.items.Count == 0)
            {
                AddLine("Nenhum registro.");
                return;
            }

            foreach (var row in section.items)
            {
                PrintValueLine(row.label, row.value);
            }
            if (!string.IsNullOrWhiteSpace(section.formattedTotal))
            {
                PrintValueLine(totalLabel, section.formattedTotal);
            }
        }

        private void PrintLogoLabel(LogoInfo logo)
        {
            if (logo == null || string.IsNullOrWhiteSpace(logo.label))
            {
                return;
            }
            AddLineCentered(logo.label, false);
        }

        private void PrintMetaLine(string label, string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return;
            }
            AddLine(label + ": " + value);
        }

        private void PrintValueLine(string label, string value)
        {
            if (string.IsNullOrWhiteSpace(label))
            {
                return;
            }
            AddLine(FormatColumns(label, value ?? string.Empty));
        }

        private void PrintSectionTitle(string title)
        {
            if (string.IsNullOrWhiteSpace(title))
            {
                return;
            }
            AddSeparator('-');
            SetBold(true);
            AddLineCentered(title.ToUpperInvariant(), false);
            SetBold(false);
        }

        private void PrintSubsectionTitle(string title)
        {
            if (string.IsNullOrWhiteSpace(title))
            {
                return;
            }
            AddSeparator('-');
            SetBold(true);
            AddLine(title.ToUpperInvariant());
            SetBold(false);
        }

        private void PrintMetaPair(string leftLabel, string leftValue, string rightLabel, string rightValue)
        {
            string left = BuildLabel(leftLabel, leftValue);
            string right = BuildLabel(rightLabel, rightValue);
            if (!string.IsNullOrWhiteSpace(left) && !string.IsNullOrWhiteSpace(right))
            {
                AddLine(FormatColumns(left, right));
                return;
            }
            if (!string.IsNullOrWhiteSpace(left))
            {
                AddLine(left);
                return;
            }
            if (!string.IsNullOrWhiteSpace(right))
            {
                AddLine(right);
            }
        }

        private string NormalizePhoneDigitsText(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return string.Empty;
            }
            var sb = new StringBuilder();
            foreach (char ch in value)
            {
                if (ch >= '0' && ch <= '9')
                {
                    sb.Append(ch);
                }
            }
            return sb.ToString();
        }

        private List<KeyValuePair<string, string>> BuildUniqueCustomerPhoneEntries(ReceiptCustomer customer)
        {
            var result = new List<KeyValuePair<string, string>>();
            if (customer == null)
            {
                return result;
            }

            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Action<string, string> add = (label, value) =>
            {
                string raw = (value ?? string.Empty).Trim();
                if (raw.Length == 0) return;
                string digits = NormalizePhoneDigitsText(raw);
                string key = digits.Length > 0 ? digits : raw.ToUpperInvariant();
                if (seen.Contains(key)) return;
                seen.Add(key);
                result.Add(new KeyValuePair<string, string>(label, raw));
            };

            add("Cel", customer.celular);
            add("Tel", customer.telefone);
            add("Cel2", customer.celular2);
            add("Tel2", customer.telefone2);

            return result;
        }

        private bool IsPhoneDuplicateOfCustomerPhones(string value, ReceiptCustomer customer)
        {
            if (string.IsNullOrWhiteSpace(value) || customer == null)
            {
                return false;
            }
            string valueDigits = NormalizePhoneDigitsText(value);
            if (valueDigits.Length == 0)
            {
                return false;
            }
            foreach (var pair in BuildUniqueCustomerPhoneEntries(customer))
            {
                string candidateDigits = NormalizePhoneDigitsText(pair.Value);
                if (candidateDigits.Length == 0) continue;
                if (string.Equals(candidateDigits, valueDigits, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        private void PrintCustomerPhonesCompact(ReceiptCustomer customer)
        {
            var entries = BuildUniqueCustomerPhoneEntries(customer);
            for (int i = 0; i < entries.Count; i += 2)
            {
                var left = entries[i];
                if (i + 1 < entries.Count)
                {
                    var right = entries[i + 1];
                    PrintMetaPair(left.Key, left.Value, right.Key, right.Value);
                }
                else
                {
                    PrintMetaLine(left.Key, left.Value);
                }
            }
        }

        private void PrintCustomerPhonesCenteredCompact(ReceiptCustomer customer)
        {
            var entries = BuildUniqueCustomerPhoneEntries(customer);
            for (int i = 0; i < entries.Count; i += 2)
            {
                string line;
                if (i + 1 < entries.Count)
                {
                    line = string.Format("{0}: {1} | {2}: {3}",
                        entries[i].Key, entries[i].Value,
                        entries[i + 1].Key, entries[i + 1].Value);
                }
                else
                {
                    line = string.Format("{0}: {1}", entries[i].Key, entries[i].Value);
                }
                foreach (var wrapped in WrapText(line.ToUpperInvariant(), Width))
                {
                    AddLineCentered(wrapped, false);
                }
            }
        }

        private void PrintEmphasisLine(string label, string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return;
            }
            string text = string.IsNullOrWhiteSpace(label) ? value : (label + " " + value);
            int maxCompact = Math.Max(10, Width / 2);
            if (text.Length <= maxCompact)
            {
                AddLineCentered(text, true, 2, 1);
                return;
            }
            SetBold(true);
            AddLine(FormatColumns(label ?? string.Empty, value));
            SetBold(false);
        }

        private void PrintItemLine(ReceiptItem item)
        {
            if (item == null)
            {
                return;
            }
            string title = string.Format("{0} {1}", item.index, item.name).Trim();
            foreach (var line in WrapText(title))
            {
                AddLine(line);
            }
            if (!string.IsNullOrWhiteSpace(item.code))
            {
                foreach (var line in WrapText("Codigo: " + item.code))
                {
                    AddLine(line);
                }
            }
            string quantity = string.IsNullOrWhiteSpace(item.quantity) ? string.Empty : item.quantity.Trim();
            string unit = string.IsNullOrWhiteSpace(item.unitPrice) ? string.Empty : item.unitPrice.Trim();
            string detail = string.Empty;
            if (!string.IsNullOrWhiteSpace(quantity) && !string.IsNullOrWhiteSpace(unit))
            {
                detail = string.Format("Qtd {0} x {1}", quantity, unit);
            }
            else if (!string.IsNullOrWhiteSpace(quantity))
            {
                detail = "Qtd " + quantity;
            }
            else if (!string.IsNullOrWhiteSpace(unit))
            {
                detail = "Unit " + unit;
            }
            string total = string.IsNullOrWhiteSpace(item.total) ? string.Empty : item.total.Trim();
            if (!string.IsNullOrWhiteSpace(detail) || !string.IsNullOrWhiteSpace(total))
            {
                AddLine(FormatColumns(detail, total));
            }
            if (item.discountValue > 0 || !string.IsNullOrWhiteSpace(item.discount))
            {
                string discountLine = !string.IsNullOrWhiteSpace(item.discount)
                    ? item.discount.Trim()
                    : FormatCurrency(item.discountValue);
                AddLine("Desconto item: - " + discountLine);
            }
            if (item.additionValue > 0 || !string.IsNullOrWhiteSpace(item.addition))
            {
                string additionLine = !string.IsNullOrWhiteSpace(item.addition)
                    ? item.addition.Trim()
                    : FormatCurrency(item.additionValue);
                AddLine("Acrescimo item: + " + additionLine);
            }
        }

        private string BuildLabel(string label, string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return string.Empty;
            }
            return string.IsNullOrWhiteSpace(label) ? value : (label + ": " + value);
        }

        private string FormatColumns(string left, string right)
        {
            if (BoldLarge) return FormatLargeColumns(left, right);
            left = left ?? string.Empty;
            right = right ?? string.Empty;
            int rightWidth = Math.Max(6, RightColumnWidth);
            int leftWidth = Math.Max(1, Width - rightWidth - 1);
            if (right.Length > rightWidth)
            {
                right = right.Substring(0, rightWidth);
            }
            if (left.Length > leftWidth)
            {
                left = left.Substring(0, leftWidth);
            }
            return left.PadRight(leftWidth) + " " + right.PadLeft(rightWidth);
        }

        private string FormatColumnsCustom(string left, string right, int rightWidth)
        {
            if (BoldLarge) return FormatLargeColumns(left, right);
            left = left ?? string.Empty;
            right = right ?? string.Empty;
            rightWidth = Math.Max(6, rightWidth);
            int leftWidth = Math.Max(1, Width - rightWidth - 1);
            if (right.Length > rightWidth)
            {
                right = right.Substring(0, rightWidth);
            }
            if (left.Length > leftWidth)
            {
                left = left.Substring(0, leftWidth);
            }
            return left.PadRight(leftWidth) + " " + right.PadLeft(rightWidth);
        }

        private string FormatLargeColumns(string left, string right)
        {
            left = (left ?? string.Empty).Trim();
            right = (right ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(right)) return left;
            if (left.Length + right.Length + 1 > Width)
                return left + "\n" + right.PadLeft(Width);
            return left.PadRight(Width - right.Length) + right;
        }

        private string BuildDanfeItemHeader(DanfeItemLayout layout)
        {
            string code = TruncateText("COD", layout.CodeWidth).PadRight(layout.CodeWidth);
            string desc = TruncateText("DESCRICAO", layout.DescWidth).PadRight(layout.DescWidth);
            string qty = TruncateText("QTD", layout.QtyWidth).PadLeft(layout.QtyWidth);
            string unit = TruncateText("UN", layout.UnitWidth).PadRight(layout.UnitWidth);
            string unitPrice = TruncateText("X VL.UN", layout.UnitPriceWidth).PadLeft(layout.UnitPriceWidth);
            string total = TruncateText("VL TOT", layout.TotalWidth).PadLeft(layout.TotalWidth);
            return code + " " + desc + " " + qty + " " + unit + " " + unitPrice + " " + total;
        }

        private string TruncateText(string value, int width)
        {
            if (string.IsNullOrEmpty(value) || width <= 0)
            {
                return string.Empty;
            }
            return value.Length > width ? value.Substring(0, width) : value;
        }

        private string FormatAccessKey(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw))
            {
                return string.Empty;
            }
            var digits = new StringBuilder();
            foreach (var ch in raw)
            {
                if (char.IsDigit(ch))
                {
                    digits.Append(ch);
                }
            }
            string source = digits.Length > 0 ? digits.ToString() : raw.Trim();
            var grouped = new StringBuilder();
            for (int i = 0; i < source.Length; i++)
            {
                if (i > 0 && i % 4 == 0)
                {
                    grouped.Append(' ');
                }
                grouped.Append(source[i]);
            }
            return grouped.ToString();
        }

        private string FormatCurrency(double value)
        {
            string raw = value.ToString("0.00").Replace('.', ',');
            return "R$ " + raw;
        }

        private bool HasQr(ReceiptQrCode qrCode)
        {
            if (qrCode == null)
            {
                return false;
            }
            return !string.IsNullOrWhiteSpace(qrCode.payload) || !string.IsNullOrWhiteSpace(qrCode.image);
        }

        private bool IsPlaceholderLabel(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return false;
            }
            return value.Trim().IndexOf("em desenvolvimento", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private void PrintQrCode(ReceiptQrCode qrCode)
        {
            if (qrCode == null ||
                (string.IsNullOrWhiteSpace(qrCode.payload) && string.IsNullOrWhiteSpace(qrCode.image)))
            {
                return;
            }

            SetAlign(TextAlign.Center);
            AddLine("QRCode");
            if (TryPrintQrImage(qrCode))
            {
                return;
            }
            if (string.IsNullOrWhiteSpace(qrCode.payload))
            {
                return;
            }
            SetAlign(TextAlign.Center);
            var data = Encoding.UTF8.GetBytes(qrCode.payload);
            byte moduleSize = ResolveQrModuleSize(qrCode);
            byte errorCorrection = ResolveQrErrorCorrection(qrCode);
            var storeLength = data.Length + 3;
            byte pL = (byte)(storeLength % 256);
            byte pH = (byte)(storeLength / 256);
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00 });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, moduleSize });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, errorCorrection });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, pL, pH, 0x31, 0x50, 0x30 });
            AppendBytes(data);
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30 });
            FeedLines(2);
            SetAlign(TextAlign.Left);
        }

        private void PrintQrCodeDanfe(ReceiptQrCode qrCode)
        {
            if (qrCode == null ||
                (string.IsNullOrWhiteSpace(qrCode.payload) && string.IsNullOrWhiteSpace(qrCode.image)))
            {
                return;
            }

            SetAlign(TextAlign.Center);
            if (TryPrintQrImage(qrCode))
            {
                return;
            }
            if (string.IsNullOrWhiteSpace(qrCode.payload))
            {
                return;
            }
            var data = Encoding.UTF8.GetBytes(qrCode.payload);
            byte moduleSize = ResolveQrModuleSize(qrCode);
            byte errorCorrection = ResolveQrErrorCorrection(qrCode);
            var storeLength = data.Length + 3;
            byte pL = (byte)(storeLength % 256);
            byte pH = (byte)(storeLength / 256);
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00 });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, moduleSize });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, errorCorrection });
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, pL, pH, 0x31, 0x50, 0x30 });
            AppendBytes(data);
            AppendBytes(new byte[] { 0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30 });
            FeedLines(2);
            SetAlign(TextAlign.Left);
        }

        private byte ResolveQrModuleSize(ReceiptQrCode qrCode)
        {
            int size = 0;
            if (qrCode != null && qrCode.moduleSize > 0)
            {
                size = qrCode.moduleSize;
            }
            if (size <= 0)
            {
                size = Width <= 42 ? 3 : 4;
            }
            size = Math.Max(1, Math.Min(16, size));
            return (byte)size;
        }

        private byte ResolveQrErrorCorrection(ReceiptQrCode qrCode)
        {
            string level = qrCode != null ? (qrCode.errorCorrection ?? string.Empty) : string.Empty;
            switch (level.Trim().ToUpperInvariant())
            {
                case "M":
                    return 0x31;
                case "Q":
                    return 0x32;
                case "H":
                    return 0x33;
                case "L":
                default:
                    return 0x30;
            }
        }

        private bool TryPrintQrImage(ReceiptQrCode qrCode)
        {
            if (qrCode == null || string.IsNullOrWhiteSpace(qrCode.image))
            {
                return false;
            }

            byte[] imageBytes = TryDecodeBase64(qrCode.image);
            if (imageBytes == null || imageBytes.Length == 0)
            {
                return false;
            }

            try
            {
                using (var ms = new MemoryStream(imageBytes))
                using (var source = new Bitmap(ms))
                {
                    if (source.Width <= 0 || source.Height <= 0)
                    {
                        return false;
                    }
                    int maxWidth = Width <= 42 ? 384 : 576;
                    using (var bitmap = ResizeBitmapToWidth(source, maxWidth))
                    {
                        SetAlign(TextAlign.Center);
                        PrintRasterImage(bitmap);
                        FeedLines(2);
                        SetAlign(TextAlign.Left);
                        return true;
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        private byte[] TryDecodeBase64(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return null;
            }
            string trimmed = value.Trim();
            int commaIndex = trimmed.IndexOf(',');
            if (trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && commaIndex >= 0)
            {
                trimmed = trimmed.Substring(commaIndex + 1);
            }
            try
            {
                return Convert.FromBase64String(trimmed);
            }
            catch
            {
                return null;
            }
        }

        private Bitmap ResizeBitmapToWidth(Bitmap source, int maxWidth)
        {
            if (source.Width <= maxWidth)
            {
                return new Bitmap(source);
            }
            double ratio = (double)maxWidth / source.Width;
            int targetWidth = maxWidth;
            int targetHeight = Math.Max(1, (int)Math.Round(source.Height * ratio));
            var resized = new Bitmap(targetWidth, targetHeight);
            using (var graphics = Graphics.FromImage(resized))
            {
                graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                graphics.DrawImage(source, 0, 0, targetWidth, targetHeight);
            }
            return resized;
        }

        private void PrintRasterImage(Bitmap bitmap)
        {
            int width = bitmap.Width;
            int height = bitmap.Height;
            int bytesPerRow = (width + 7) / 8;
            // GS v 0 has a model-specific height limit (e.g. 2303 dots on
            // TM-T20/TM-T88V). An oversized command can expose its bitmap bytes
            // as text. Bound every command, including long multi-QR receipts.
            const int maxBandHeight = 128;
            for (int top = 0; top < height; top += maxBandHeight)
            {
                int bandHeight = Math.Min(maxBandHeight, height - top);
                var data = new byte[bytesPerRow * bandHeight];
                for (int row = 0; row < bandHeight; row++)
                {
                    for (int x = 0; x < width; x++)
                    {
                        Color color = bitmap.GetPixel(x, top + row);
                        int luminance = (color.R + color.G + color.B) / 3;
                        if (luminance < 128)
                        {
                            int index = row * bytesPerRow + (x / 8);
                            data[index] |= (byte)(0x80 >> (x % 8));
                        }
                    }
                }
                byte xL = (byte)(bytesPerRow % 256);
                byte xH = (byte)(bytesPerRow / 256);
                byte yL = (byte)(bandHeight % 256);
                byte yH = (byte)(bandHeight / 256);
                AppendBytes(new byte[] { 0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH });
                AppendBytes(data);
            }
        }

        private void AddSeparator()
        {
            AddSeparator('-');
        }

        private void AddSeparator(char ch)
        {
            AddLine(new string(ch, Width));
        }

        private void AddLine(string text)
        {
            var fragments = BoldLarge ? (text ?? string.Empty).Split('\n') : new[] { text };
            foreach (var fragment in fragments)
            {
                if (BoldLarge && fragment.Length > 0 && fragment.Length <= Width) WriteLine(fragment);
                else foreach (var line in WrapText(fragment)) WriteLine(line);
            }
        }

        private void AddLineCentered(string text, bool bold)
        {
            AddLineCentered(text, bold, 1, 1);
        }

        private void AddLineCentered(string text, bool bold, int widthMultiplier, int heightMultiplier)
        {
            if (string.IsNullOrWhiteSpace(text))
            {
                return;
            }
            widthMultiplier = Math.Max(1, Math.Min(2, widthMultiplier));
            heightMultiplier = Math.Max(1, Math.Min(2, heightMultiplier));
            int maxWidth = Math.Max(1, Width / widthMultiplier);
            SetAlign(TextAlign.Center);
            SetTextSize(widthMultiplier, heightMultiplier);
            if (bold)
            {
                SetBold(true);
            }
            foreach (var line in WrapText(text, maxWidth))
            {
                WriteLine(line);
            }
            if (bold)
            {
                SetBold(false);
            }
            SetTextSize(1, 1);
            SetAlign(TextAlign.Left);
        }

        private void SetAlign(TextAlign align)
        {
            AppendBytes(new byte[] { 0x1B, 0x61, (byte)align });
        }

        private void SetBold(bool enabled)
        {
            AppendBytes(new byte[] { 0x1B, 0x45, enabled || BoldLarge ? (byte)1 : (byte)0 });
        }

        private void SetUnderline(bool enabled)
        {
            AppendBytes(new byte[] { 0x1B, 0x2D, enabled ? (byte)1 : (byte)0 });
        }

        private void SetFont(FontMode font)
        {
            AppendBytes(new byte[] { 0x1B, 0x4D, (byte)font });
        }

        private void SetTextSize(int widthMultiplier, int heightMultiplier)
        {
            widthMultiplier = Math.Max(1, Math.Min(2, widthMultiplier));
            heightMultiplier = BoldLarge ? 2 : Math.Max(1, Math.Min(2, heightMultiplier));
            int value = ((widthMultiplier - 1) << 4) | (heightMultiplier - 1);
            AppendBytes(new byte[] { 0x1D, 0x21, (byte)value });
        }

        private void WriteLine(string text)
        {
            AppendText(text ?? string.Empty);
            NewLine();
        }

        private void AppendText(string text)
        {
            if (string.IsNullOrEmpty(text))
            {
                return;
            }
            var bytes = Encoding.GetBytes(text);
            AppendBytes(bytes);
        }

        private void NewLine()
        {
            Buffer.Add(0x0A);
        }

        private void FeedLines(int count)
        {
            for (int i = 0; i < count; i++)
            {
                NewLine();
            }
        }

        private void Cut()
        {
            AppendBytes(new byte[] { 0x1D, 0x56, 0x42, 0x00 });
        }

        private void AppendBytes(byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0)
            {
                return;
            }
            Buffer.AddRange(bytes);
        }

        private string FormatLine(string left, string right)
        {
            left = left ?? string.Empty;
            right = right ?? string.Empty;
            if (left.Length + right.Length + 1 > Width)
            {
                int maxLeft = Math.Max(0, Width - right.Length - 1);
                if (left.Length > maxLeft)
                {
                    left = left.Substring(0, maxLeft);
                }
            }
            int spaces = Width - left.Length - right.Length;
            if (spaces < 1)
            {
                spaces = 1;
            }
            return left + new string(' ', spaces) + right;
        }

        private IEnumerable<string> WrapText(string text)
        {
            return WrapText(text, Width);
        }

        private IEnumerable<string> WrapText(string text, int maxWidth)
        {
            if (string.IsNullOrWhiteSpace(text))
            {
                return new List<string>();
            }

            maxWidth = Math.Max(1, maxWidth);
            var lines = new List<string>();
            var words = text.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            var current = new StringBuilder();

            foreach (var word in words)
            {
                if (word.Length > maxWidth)
                {
                    if (current.Length > 0)
                    {
                        lines.Add(current.ToString());
                        current.Clear();
                    }
                    int index = 0;
                    while (index < word.Length)
                    {
                        int length = Math.Min(maxWidth, word.Length - index);
                        lines.Add(word.Substring(index, length));
                        index += length;
                    }
                    continue;
                }

                if (current.Length == 0)
                {
                    current.Append(word);
                    continue;
                }

                if (current.Length + 1 + word.Length <= maxWidth)
                {
                    current.Append(' ').Append(word);
                }
                else
                {
                    lines.Add(current.ToString());
                    current.Clear();
                    current.Append(word);
                }
            }

            if (current.Length > 0)
            {
                lines.Add(current.ToString());
            }

            return lines;
        }
    }
    public static class RasterReceiptBuilder
    {
        private static readonly Dictionary<char, string> Code39Patterns = new Dictionary<char, string>
        {
            {'0', "nnnwwnwnn"}, {'1', "wnnwnnnnw"}, {'2', "nnwwnnnnw"}, {'3', "wnwwnnnnn"},
            {'4', "nnnwwnnnw"}, {'5', "wnnwwnnnn"}, {'6', "nnwwwnnnn"}, {'7', "nnnwnnwnw"},
            {'8', "wnnwnnwnn"}, {'9', "nnwwnnwnn"}, {'A', "wnnnnwnnw"}, {'B', "nnwnnwnnw"},
            {'C', "wnwnnwnnn"}, {'D', "nnnnwwnnw"}, {'E', "wnnnwwnnn"}, {'F', "nnwnwwnnn"},
            {'G', "nnnnnwwnw"}, {'H', "wnnnnwwnn"}, {'I', "nnwnnwwnn"}, {'J', "nnnnwwwnn"},
            {'K', "wnnnnnnww"}, {'L', "nnwnnnnww"}, {'M', "wnwnnnnwn"}, {'N', "nnnnwnnww"},
            {'O', "wnnnwnnwn"}, {'P', "nnwnwnnwn"}, {'Q', "nnnnnnwww"}, {'R', "wnnnnnwwn"},
            {'S', "nnwnnnwwn"}, {'T', "nnnnwnwwn"}, {'U', "wwnnnnnnw"}, {'V', "nwwnnnnnw"},
            {'W', "wwwnnnnnn"}, {'X', "nwnnwnnnw"}, {'Y', "wwnnwnnnn"}, {'Z', "nwwnwnnnn"},
            {'-', "nwnnnnwnw"}, {'.', "wwnnnnwnn"}, {' ', "nwwnnnwnn"}, {'$', "nwnwnwnnn"},
            {'/', "nwnwnnnwn"}, {'+', "nwnnnwnwn"}, {'%', "nnnwnwnwn"}, {'*', "nwnnwnwnn"}
        };

        public static Bitmap Build(ReceiptDocument doc, int pixelWidth)
        {
            pixelWidth = pixelWidth <= 384 ? 384 : 576;
            if (doc != null && string.Equals(doc.type, "agenda_entrega", StringComparison.OrdinalIgnoreCase))
                return BuildAgendaDelivery(doc, pixelWidth);
            if (doc != null && string.Equals(doc.type, "orcamento", StringComparison.OrdinalIgnoreCase))
                return BuildBusinessDocument(doc, pixelWidth, true);
            if (doc != null && string.Equals(doc.type, "fechamento", StringComparison.OrdinalIgnoreCase))
                return BuildBusinessDocument(doc, pixelWidth, false);
            if (doc != null && string.Equals(doc.type, "agenda_comissoes", StringComparison.OrdinalIgnoreCase))
            {
                return BuildAgendaComissoes(doc, pixelWidth);
            }
            int estimatedItems = doc != null && doc.items != null ? doc.items.Count : 0;
            string documentType = doc != null ? (doc.type ?? string.Empty) : string.Empty;
            string documentVariant = doc != null ? (doc.variant ?? string.Empty) : string.Empty;
            bool isFiscal = string.Equals(documentType, "nfce", StringComparison.OrdinalIgnoreCase) || string.Equals(documentType, "danfe", StringComparison.OrdinalIgnoreCase) || documentVariant.IndexOf("fiscal", StringComparison.OrdinalIgnoreCase) >= 0 || documentVariant.IndexOf("danfe", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isDelivery = doc != null && (string.Equals(documentType, "delivery", StringComparison.OrdinalIgnoreCase) || doc.delivery != null);
            int fiscalDocumentCount = doc != null && doc.qrCodes != null ? doc.qrCodes.Count : 0;
            int canvasHeight = (fiscalDocumentCount * 900) + Math.Max(1800, 1500 + (estimatedItems * 150) + (isDelivery ? 600 : 0) + (isFiscal ? 450 : 0));
            bool boldLarge = doc != null && string.Equals(doc.printModel, "bold-large", StringComparison.Ordinal);
            float enlargement = boldLarge ? 5f : 0f;
            if (boldLarge) canvasHeight += 2000 + (estimatedItems * 150);
            var canvas = new Bitmap(pixelWidth, canvasHeight, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
            float y = 22f;
            int margin = pixelWidth <= 384 ? 16 : 22;
            float contentWidth = pixelWidth - (margin * 2);

            using (var graphics = Graphics.FromImage(canvas))
            using (var black = new SolidBrush(Color.Black))
            using (var storeFont = new Font("Arial", (pixelWidth <= 384 ? 25f : 30f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var legalFont = new Font("Arial", (pixelWidth <= 384 ? 14f : 16f) + enlargement, boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var bodyFont = new Font("Arial", (pixelWidth <= 384 ? 14f : 16f) + enlargement, boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var bodyBold = new Font("Arial", (pixelWidth <= 384 ? 14f : 16f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var titleFont = new Font("Arial", (pixelWidth <= 384 ? 18f : 21f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var totalFont = new Font("Arial", (pixelWidth <= 384 ? 19f : 23f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var itemFont = new Font("Arial", (pixelWidth <= 384 ? 12f : 14f) + enlargement, boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var itemBold = new Font("Arial", (pixelWidth <= 384 ? 11f : 13f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var smallFont = new Font("Arial", (pixelWidth <= 384 ? 11f : 13f) + enlargement, boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var smallBold = new Font("Arial", (pixelWidth <= 384 ? 11f : 13f) + enlargement, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var dashed = new Pen(Color.Black, 1f))
            {
                graphics.Clear(Color.White);
                graphics.PageUnit = GraphicsUnit.Pixel;
                graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.None;
                graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
                dashed.DashStyle = System.Drawing.Drawing2D.DashStyle.Dash;

                ReceiptMeta meta = doc != null ? doc.meta : null;
                ReceiptTotals totals = doc != null ? doc.totals : null;
                string store = meta != null ? meta.store : string.Empty;
                string legal = meta != null ? meta.legalName : string.Empty;
                string address = meta != null ? meta.address : string.Empty;
                string saleCode = meta != null ? meta.saleCode : string.Empty;
                string pdv = meta != null ? meta.pdv : string.Empty;
                string date = meta != null ? meta.date : string.Empty;

                y = DrawCentered(graphics, (store ?? "E o Bicho").ToUpperInvariant(), FitFont(graphics, store ?? "E o Bicho", storeFont, contentWidth), black, margin, y, contentWidth, 3f);
                if (!string.IsNullOrWhiteSpace(legal) && !string.Equals(store, legal, StringComparison.OrdinalIgnoreCase))
                    y = DrawCentered(graphics, legal.ToUpperInvariant(), legalFont, black, margin, y, contentWidth, 2f);
                if (!string.IsNullOrWhiteSpace(address))
                    y = DrawCentered(graphics, address, bodyFont, black, margin, y, contentWidth, 2f);

                var registrations = new List<string>();
                if (meta != null && !string.IsNullOrWhiteSpace(meta.cnpj)) registrations.Add("CNPJ: " + meta.cnpj);
                if (meta != null && !string.IsNullOrWhiteSpace(meta.stateRegistration)) registrations.Add("IE: " + meta.stateRegistration);
                if (meta != null && !string.IsNullOrWhiteSpace(meta.municipalRegistration)) registrations.Add("IM: " + meta.municipalRegistration);
                if (registrations.Count > 0)
                    y = DrawCentered(graphics, string.Join("   ", registrations.ToArray()), bodyFont, black, margin, y, contentWidth, 2f);
                if (meta != null && !string.IsNullOrWhiteSpace(meta.phone))
                    y = DrawCentered(graphics, "Telefone: " + meta.phone, smallFont, black, margin, y, contentWidth, 2f);

                y += 7f;
                DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 13f;
                y = DrawCentered(graphics, "EXTRATO " + (string.IsNullOrWhiteSpace(saleCode) ? (isDelivery ? "DELIVERY" : "VENDA") : saleCode), titleFont, black, margin, y, contentWidth, 2f);
                y = DrawCentered(graphics, isFiscal ? "DANFE NFC-e" : isDelivery ? "COMANDA DE DELIVERY" : fiscalDocumentCount > 0 ? "COMPROVANTE DA VENDA" : "CUPOM NÃO FISCAL", titleFont, black, margin, y, contentWidth, 3f);
                y += 5f;
                DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 13f;

                float[] widths = new float[] { .105f, .365f, .09f, .075f, .18f, .185f };
                string[] headers = new string[] { "CÓD.", "DESCRIÇÃO", "QTD.", "UN", "VL.UN", "VL.ITEM" };
                if (boldLarge) y = DrawLeft(graphics, "ITENS · QTD. × VL.UN · VL.ITEM", itemBold, black, margin, y, contentWidth, 5f);
                else
                {
                    DrawTableRow(graphics, headers, itemBold, black, margin, y, contentWidth, widths, 22f, true);
                    y += 25f;
                }
                DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 10f;

                if (doc != null && doc.items != null)
                {
                    foreach (ReceiptItem item in doc.items)
                    {
                        if (item == null) continue;
                        if (boldLarge)
                        {
                            y = DrawLeft(graphics, (item.code + " " + item.name).Trim(), itemFont, black, margin, y, contentWidth, 1f);
                            y = DrawValueRow(graphics, item.quantity + " UN × " + StripCurrency(item.unitPrice), StripCurrency(item.total), itemFont, black, margin, y, contentWidth, 7f, true);
                            continue;
                        }
                        string[] cells = new string[] { item.code ?? string.Empty, item.name ?? string.Empty, item.quantity ?? string.Empty, "UN", StripCurrency(item.unitPrice), StripCurrency(item.total) };
                        float descWidth = contentWidth * widths[1] - 5f;
                        float measured = MeasureWrappedHeight(graphics, cells[1], itemFont, descWidth);
                        float rowHeight = Math.Max(28f, measured + 8f);
                        DrawTableRow(graphics, cells, itemFont, black, margin, y, contentWidth, widths, rowHeight, false);
                        y += rowHeight;
                    }
                }

                y += 3f; DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 12f;
                y = DrawValueRow(graphics, "Total bruto", totals != null ? totals.subtotal : string.Empty, bodyFont, black, margin, y, contentWidth, 3f, boldLarge);
                if (totals != null && totals.discountValue > 0)
                    y = DrawValueRow(graphics, "Desconto", totals.discount, bodyFont, black, margin, y, contentWidth, 3f, boldLarge);
                if (totals != null && totals.additionValue > 0)
                    y = DrawValueRow(graphics, "Acréscimo", totals.addition, bodyFont, black, margin, y, contentWidth, 3f, boldLarge);
                y = DrawValueRow(graphics, "TOTAL", totals != null ? totals.total : string.Empty, totalFont, black, margin, y, contentWidth, 4f, boldLarge);
                if (doc != null && doc.payments != null)
                {
                    foreach (ReceiptPayment payment in doc.payments)
                    {
                        if (payment == null) continue;
                        y = DrawValueRow(graphics, payment.label ?? "Pagamento", payment.value ?? string.Empty, bodyFont, black, margin, y, contentWidth, 3f, boldLarge);
                    }
                }
                if (totals != null && totals.changeValue > 0)
                    y = DrawValueRow(graphics, "Troco", totals.change, bodyFont, black, margin, y, contentWidth, 3f, boldLarge);

                if (isDelivery)
                {
                    ReceiptCustomer deliveryCustomer = doc.customer;
                    ReceiptDelivery deliveryInfo = doc.delivery;
                    y += 5f;
                    DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 13f;
                    y = DrawCentered(graphics, "DADOS PARA ENTREGA", bodyBold, black, margin, y, contentWidth, 4f);
                    if (deliveryCustomer != null)
                    {
                        y = DrawLeft(graphics, "Cliente: " + (deliveryCustomer.name ?? string.Empty), bodyBold, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(deliveryCustomer.document)) y = DrawLeft(graphics, "Documento: " + deliveryCustomer.document, smallFont, black, margin, y, contentWidth, 2f);
                        var phoneEntries = BuildCustomerPhoneLines(deliveryCustomer);
                        foreach (string phoneLine in phoneEntries) y = DrawLeft(graphics, phoneLine, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(deliveryCustomer.address)) y = DrawLeft(graphics, "Endereço: " + deliveryCustomer.address, bodyBold, black, margin, y, contentWidth, 3f);
                    }
                    if (deliveryInfo != null)
                    {
                        if (!string.IsNullOrWhiteSpace(deliveryInfo.type)) y = DrawLeft(graphics, "Tipo: " + deliveryInfo.type, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(deliveryInfo.scheduledAt)) y = DrawLeft(graphics, "Previsão: " + deliveryInfo.scheduledAt, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(deliveryInfo.courier)) y = DrawLeft(graphics, "Entregador: " + deliveryInfo.courier, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(deliveryInfo.notes)) y = DrawLeft(graphics, "Observações: " + deliveryInfo.notes, smallFont, black, margin, y, contentWidth, 2f);
                    }
                }

                ReceiptCustomer customer = doc != null ? doc.customer : null;
                bool showCustomer = customer != null && (!string.IsNullOrWhiteSpace(customer.document) || (!string.IsNullOrWhiteSpace(customer.name) && !string.Equals(customer.name, "Consumidor final", StringComparison.OrdinalIgnoreCase)));
                if (showCustomer && !isDelivery)
                {
                    y += 4f; DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 12f;
                    y = DrawCentered(graphics, "DADOS DO CLIENTE", bodyBold, black, margin, y, contentWidth, 4f);
                    y = DrawLeft(graphics, "Cliente: " + (customer.name ?? string.Empty), bodyBold, black, margin, y, contentWidth, 2f);
                    if (!string.IsNullOrWhiteSpace(customer.document)) y = DrawLeft(graphics, "Documento: " + customer.document, smallFont, black, margin, y, contentWidth, 2f);
                    var phoneEntries = BuildCustomerPhoneLines(customer);
                    foreach (string phoneLine in phoneEntries) y = DrawLeft(graphics, phoneLine, smallFont, black, margin, y, contentWidth, 2f);
                    if (!string.IsNullOrWhiteSpace(customer.address)) y = DrawLeft(graphics, "Endereço: " + customer.address, bodyBold, black, margin, y, contentWidth, 3f);
                }

                y += 4f; DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 12f;
                if (!string.IsNullOrWhiteSpace(pdv)) y = DrawLeft(graphics, "PDV: " + pdv, smallFont, black, margin, y, contentWidth, 2f);
                if (meta != null && !string.IsNullOrWhiteSpace(meta.sellerName)) y = DrawLeft(graphics, "Vendedor: " + meta.sellerName, smallBold, black, margin, y, contentWidth, 2f);
                if (!string.IsNullOrWhiteSpace(date)) y = DrawCentered(graphics, date, smallFont, black, margin, y, contentWidth, 2f);
                if (!string.IsNullOrWhiteSpace(saleCode))
                {
                    y = DrawCentered(graphics, saleCode, smallBold, black, margin, y + 2f, contentWidth, 2f);
                    y = DrawCode39(graphics, saleCode, black, margin, y + 3f, contentWidth, pixelWidth <= 384 ? 50f : 62f);
                }
                if (isFiscal)
                {
                    y += 7f; DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 12f;
                    y = DrawCentered(graphics, "DOCUMENTO AUXILIAR DA NOTA FISCAL DE CONSUMIDOR ELETRÔNICA", smallBold, black, margin, y, contentWidth, 3f);
                    if (meta != null && (!string.IsNullOrWhiteSpace(meta.fiscalNumber) || !string.IsNullOrWhiteSpace(meta.fiscalSerie)))
                        y = DrawCentered(graphics, "NFC-e nº " + (meta.fiscalNumber ?? string.Empty) + "  Série " + (meta.fiscalSerie ?? string.Empty), bodyBold, black, margin, y, contentWidth, 3f);
                    if (meta != null && !string.IsNullOrWhiteSpace(meta.accessKey))
                    {
                        y = DrawCentered(graphics, "CHAVE DE ACESSO", smallBold, black, margin, y, contentWidth, 2f);
                        y = DrawCentered(graphics, GroupAccessKey(meta.accessKey), smallFont, black, margin, y, contentWidth, 3f);
                    }
                    if (meta != null && !string.IsNullOrWhiteSpace(meta.protocol))
                        y = DrawCentered(graphics, "Protocolo de autorização: " + meta.protocol, smallFont, black, margin, y, contentWidth, 3f);
                    if (meta != null && meta.contingency)
                        y = DrawCentered(graphics, "EMITIDA EM CONTINGÊNCIA - PENDENTE DE AUTORIZAÇÃO", smallBold, black, margin, y, contentWidth, 3f);
                    if (meta != null && !string.IsNullOrWhiteSpace(meta.environment) && (meta.environment == "2" || meta.environment.IndexOf("homolog", StringComparison.OrdinalIgnoreCase) >= 0))
                        y = DrawCentered(graphics, "EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO - SEM VALOR FISCAL", smallBold, black, margin, y, contentWidth, 3f);
                    if (doc != null && doc.qrCode != null && !string.IsNullOrWhiteSpace(doc.qrCode.image))
                    {
                        y = DrawCentered(graphics, "CONSULTE A NFC-e PELO QR CODE", smallBold, black, margin, y + 5f, contentWidth, 3f);
                        y = DrawQrImage(graphics, doc.qrCode.image, margin, y + 4f, contentWidth);
                    }
                }
                else
                {
                    y = DrawCentered(graphics, isDelivery ? "COMANDA DE ENTREGA - SEM VALOR FISCAL" : "DOCUMENTO SEM VALOR FISCAL", smallBold, black, margin, y + 8f, contentWidth, 2f);
                }

                if (doc != null && doc.qrCodes != null)
                {
                    foreach (ReceiptQrCode code in doc.qrCodes)
                    {
                        if (code == null) continue;
                        y += 7f; DrawSeparator(graphics, dashed, margin, y, contentWidth); y += 12f;
                        y = DrawCentered(graphics, code.label ?? "DOCUMENTO FISCAL", bodyBold, black, margin, y, contentWidth, 3f);
                        if (!string.IsNullOrWhiteSpace(code.issuerName)) y = DrawCentered(graphics, "Emitente: " + code.issuerName, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(code.issuerCnpj)) y = DrawCentered(graphics, "CNPJ: " + code.issuerCnpj, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(code.number)) y = DrawCentered(graphics, "Nº " + code.number + (string.IsNullOrWhiteSpace(code.series) ? "" : "  Série " + code.series), bodyBold, black, margin, y, contentWidth, 3f);
                        if (!string.IsNullOrWhiteSpace(code.total)) y = DrawCentered(graphics, "Valor da nota: " + code.total, smallFont, black, margin, y, contentWidth, 2f);
                        if (code.approximateTaxes != null)
                        {
                            ReceiptApproximateTaxes tax = code.approximateTaxes;
                            var culture = new System.Globalization.CultureInfo("pt-BR");
                            y = DrawCentered(graphics, "Tributos aprox. serviço: R$ " + tax.total.ToString("F2", culture), smallFont, black, margin, y, contentWidth, 2f);
                            var amounts = new List<string>();
                            if (tax.federal.HasValue) amounts.Add("Federal R$ " + tax.federal.Value.ToString("F2", culture));
                            if (tax.state.HasValue) amounts.Add("Estadual R$ " + tax.state.Value.ToString("F2", culture));
                            if (tax.municipal.HasValue) amounts.Add("Municipal R$ " + tax.municipal.Value.ToString("F2", culture));
                            if (amounts.Count > 0) y = DrawCentered(graphics, string.Join(" / ", amounts), smallFont, black, margin, y, contentWidth, 2f);
                            var sources = new List<string>();
                            if (!string.IsNullOrWhiteSpace(tax.source)) sources.Add(tax.source);
                            if (!string.IsNullOrWhiteSpace(tax.version)) sources.Add(tax.version);
                            if (!string.IsNullOrWhiteSpace(tax.referenceCode)) sources.Add(tax.referenceCode);
                            if (sources.Count > 0) y = DrawCentered(graphics, "Fonte: " + string.Join(" / ", sources), smallFont, black, margin, y, contentWidth, 2f);
                        }
                        if (!string.IsNullOrWhiteSpace(code.accessKey)) y = DrawCentered(graphics, "Chave: " + GroupAccessKey(code.accessKey), smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(code.protocol)) y = DrawCentered(graphics, "Protocolo: " + code.protocol, smallFont, black, margin, y, contentWidth, 2f);
                        if (!string.IsNullOrWhiteSpace(code.verificationCode)) y = DrawCentered(graphics, "Verificação: " + code.verificationCode, smallFont, black, margin, y, contentWidth, 2f);
                        if (code.environment == "2" || (!string.IsNullOrWhiteSpace(code.environment) && code.environment.IndexOf("homolog", StringComparison.OrdinalIgnoreCase) >= 0))
                            y = DrawCentered(graphics, "HOMOLOGAÇÃO - SEM VALOR FISCAL", smallBold, black, margin, y, contentWidth, 3f);
                        if (!string.IsNullOrWhiteSpace(code.image)) y = DrawQrImage(graphics, code.image, margin, y + 4f, contentWidth);
                        else if (!string.IsNullOrWhiteSpace(code.payload)) y = DrawCentered(graphics, code.payload, smallFont, black, margin, y, contentWidth, 4f);
                    }
                    if (doc.footer != null && doc.footer.lines != null)
                        foreach (string line in doc.footer.lines) y = DrawCentered(graphics, line, smallFont, black, margin, y + 3f, contentWidth, 2f);
                }

                if (boldLarge && y + 24f > canvas.Height) throw new InvalidOperationException("O comprovante excede o tamanho de impressão.");
                int finalHeight = Math.Min(canvas.Height, Math.Max(240, (int)Math.Ceiling(y + 24f)));
                var result = new Bitmap(pixelWidth, finalHeight, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                using (var finalGraphics = Graphics.FromImage(result))
                {
                    finalGraphics.Clear(Color.White);
                    finalGraphics.DrawImageUnscaled(canvas, 0, 0);
                }
                canvas.Dispose();
                return result;
            }
        }

        private static Bitmap BuildBusinessDocument(ReceiptDocument doc, int pixelWidth, bool budget)
        {
            bool bold = string.Equals(doc.printModel, "bold-large", StringComparison.Ordinal);
            float large = bold ? 5f : 0f;
            int margin = pixelWidth <= 384 ? 16 : 22;
            int width = pixelWidth - margin * 2;
            int itemCount = (doc.items == null ? 0 : doc.items.Count) + (doc.cashComparison == null ? 0 : doc.cashComparison.Count)
                + SectionCount(doc.previsto) + SectionCount(doc.apurado) + SectionCount(doc.recebimentos)
                + (doc.payments == null ? 0 : doc.payments.Count);
            int textSize = doc.items == null ? 0 : doc.items.Sum(item => item == null ? 0 : (item.name ?? "").Length);
            int canvasHeight = 1750 + itemCount * (bold ? 130 : 90) + textSize * 3
                + (doc.footer == null || doc.footer.lines == null ? 0 : doc.footer.lines.Sum(line => (line ?? "").Length * 3));
            using (var canvas = new Bitmap(pixelWidth, canvasHeight, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            using (var g = Graphics.FromImage(canvas))
            using (var ink = new SolidBrush(Color.Black))
            using (var rule = new Pen(Color.Black, 1f))
            using (var storeFont = new Font("Arial", (pixelWidth <= 384 ? 23f : 28f) + large, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var title = new Font("Arial", (pixelWidth <= 384 ? 20f : 23f) + large, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var regular = new Font("Arial", (pixelWidth <= 384 ? 14f : 16f) + large, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var section = new Font("Arial", regular.Size, FontStyle.Bold, GraphicsUnit.Pixel))
            {
                g.Clear(Color.White);
                g.PageUnit = GraphicsUnit.Pixel;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
                float y = 19f;
                Action line = () => { y += 5f; DrawSeparator(g, rule, margin, y, width); y += 10f; };
                Action<string, string> metaLine = (label, value) => {
                    if (!string.IsNullOrWhiteSpace(value)) y = DrawLeft(g, label + value, regular, ink, margin, y, width, 3f);
                };
                Action<string> heading = label => { y = DrawLeft(g, label, section, ink, margin, y, width, 5f); };
                Action<string, string> amount = (label, value) => {
                    if (!string.IsNullOrWhiteSpace(value)) y = DrawValueRow(g, label, value, regular, ink, margin, y, width, 4f, true);
                };
                var meta = doc.meta ?? new ReceiptMeta();
                y = DrawCentered(g, meta.store, storeFont, ink, margin, y, width, 3f);
                if (!string.Equals(meta.store, meta.legalName, StringComparison.OrdinalIgnoreCase))
                    y = DrawCentered(g, meta.legalName, regular, ink, margin, y, width, 2f);
                y = DrawCentered(g, meta.address, regular, ink, margin, y, width, 2f);
                if (!string.IsNullOrWhiteSpace(meta.cnpj)) y = DrawCentered(g, "CNPJ: " + meta.cnpj, regular, ink, margin, y, width, 2f);
                if (!string.IsNullOrWhiteSpace(meta.phone)) y = DrawCentered(g, "Telefone: " + meta.phone, regular, ink, margin, y, width, 2f);
                line();
                bool command = budget && string.Equals(doc.title, "Comanda", StringComparison.OrdinalIgnoreCase);
                y = DrawCentered(g, command ? "COMANDA" : budget ? "ORÇAMENTO" : "FECHAMENTO DE CAIXA", title, ink, margin, y, width, 5f);
                string code = budget && doc.budget != null ? doc.budget.code : meta.budgetCode;
                y = DrawCentered(g, command ? "Código da comanda: " + code : string.IsNullOrWhiteSpace(code) ? meta.saleCode : code, section, ink, margin, y, width, 5f);
                if (budget)
                {
                    metaLine("Emitido em: ", meta.date);
                    if (!command) metaLine("Validade: ", doc.budget == null ? meta.validUntil : doc.budget.validUntil);
                    metaLine("Situação: ", doc.budget == null ? "" : doc.budget.status);
                    metaLine("Vendedor: ", meta.sellerName);
                }
                else
                {
                    metaLine("Abertura: ", meta.openedAt);
                    metaLine("Fechamento: ", meta.closedAt);
                    metaLine("Operador: ", meta.@operator ?? meta.operatorName);
                }
                metaLine("PDV: ", meta.pdv);
                line();
                if (budget)
                {
                    if (doc.customer != null && !string.IsNullOrWhiteSpace(doc.customer.name))
                    {
                        heading("CLIENTE");
                        metaLine("", doc.customer.name);
                        metaLine("Documento: ", doc.customer.document);
                        metaLine("Pet: ", doc.customer.pet);
                        foreach (string phone in BuildCustomerPhoneLines(doc.customer)) metaLine("", phone);
                        metaLine("Endereço: ", doc.customer.address);
                        line();
                    }
                    heading("ITENS");
                    float[] widths = command && pixelWidth <= 384 ? new[] { .095f, .445f, .255f, .205f } : new[] { .075f, .465f, .255f, .205f };
                    if (!bold) y = DrawBusinessRow(g, new[] { "#", "DESCRIÇÃO", "QTD. × UNIT.", "TOTAL" }, widths, section, ink, margin, y, width, 5f);
                    foreach (ReceiptItem item in doc.items ?? new List<ReceiptItem>())
                    {
                        if (item == null) continue;
                        string qtyAndPrice = item.quantity + " × " + StripCurrency(item.unitPrice);
                        if (bold)
                        {
                            y = DrawLeft(g, (item.code + "  " + item.name).Trim(), section, ink, margin, y, width, 2f);
                            y = DrawValueRow(g, qtyAndPrice, item.total, regular, ink, margin, y, width, 7f, true);
                        }
                        else
                        {
                            string description = item.name + (string.IsNullOrWhiteSpace(item.code) ? "" : "\nCód. " + item.code);
                            y = DrawBusinessRow(g, new[] { item.index, description, qtyAndPrice, StripCurrency(item.total) }, widths, regular, ink, margin, y, width, 6f);
                        }
                    }
                    line();
                    var total = doc.totals ?? new ReceiptTotals();
                    amount("Subtotal", total.subtotal);
                    if (total.discountValue > 0) amount("Desconto", total.discount);
                    if (total.additionValue > 0) amount("Acréscimo", total.addition);
                    y = DrawValueRow(g, "TOTAL", total.total, title, ink, margin, y, width, 5f, true);
                    if (doc.payments != null && doc.payments.Any(p => p != null && !string.IsNullOrWhiteSpace(p.value)))
                    {
                        line();
                        heading("PAGAMENTOS SUGERIDOS");
                        foreach (var payment in doc.payments) if (payment != null) amount(payment.label, payment.value);
                    }
                }
                else
                {
                    heading("RESUMO DO CAIXA");
                    if (doc.summary != null)
                    {
                        if (doc.summary.abertura != null) amount("Valor de abertura", doc.summary.abertura.formatted);
                        if (doc.summary.recebido != null) amount("Recebido", doc.summary.recebido.formatted);
                        if (doc.summary.recebimentosCliente != null) amount("Recebimentos de clientes", doc.summary.recebimentosCliente.formatted);
                        if (doc.summary.saldo != null) amount("Saldo", doc.summary.saldo.formatted);
                    }
                    var totals = doc.totals ?? new ReceiptTotals();
                    amount("Total previsto", doc.previsto == null ? totals.subtotal : doc.previsto.formattedTotal);
                    amount("Total apurado", doc.apurado == null ? totals.total : doc.apurado.formattedTotal);
                    if (!string.IsNullOrWhiteSpace(doc.cashDifference))
                        y = DrawValueRow(g, "DIFERENÇA", doc.cashDifference, title, ink, margin, y, width, 5f, true);
                    line();
                    if (doc.cashComparison != null && doc.cashComparison.Count > 0)
                    {
                        heading("CONFERÊNCIA POR MEIO");
                        if (bold && pixelWidth <= 384)
                        {
                            foreach (var row in doc.cashComparison)
                            {
                                if (row == null) continue;
                                heading(row.label);
                                amount("Previsto", row.expected);
                                amount("Apurado", row.counted);
                                y += 5f;
                            }
                        }
                        else
                        {
                            float[] widths = { .40f, .30f, .30f };
                            y = DrawBusinessRow(g, new[] { "MEIO", "PREVISTO", "APURADO" }, widths, section, ink, margin, y, width, 4f);
                            foreach (var row in doc.cashComparison)
                                if (row != null) y = DrawBusinessRow(g, new[] { row.label, row.expected, row.counted }, widths, regular, ink, margin, y, width, 6f);
                        }
                    }
                    else
                    {
                        var sections = new[] { doc.recebimentos, doc.previsto, doc.apurado };
                        var labels = new[] { "RECEBIMENTOS", "PREVISTO POR MEIO", "APURADO POR MEIO" };
                        for (int i = 0; i < sections.Length; i++)
                        {
                            if (SectionCount(sections[i]) == 0) continue;
                            heading(labels[i]);
                            foreach (var row in sections[i].items) if (row != null) amount(row.label, row.value);
                        }
                    }
                    metaLine("Observação: ", doc.closingNote);
                }
                line();
                string footer = command ? "COMANDA SEM VALOR FISCAL" : budget ? "ORÇAMENTO SEM VALOR FISCAL" : "CONFERÊNCIA INTERNA • SEM VALOR FISCAL";
                foreach (var entry in (doc.footer == null ? null : doc.footer.lines) ?? new List<string>())
                    if (!string.Equals(entry, footer, StringComparison.OrdinalIgnoreCase))
                        y = DrawCentered(g, entry, regular, ink, margin, y, width, 3f);
                y = DrawCentered(g, footer, section, ink, margin, y + 3f, width, 3f);
                return canvas.Clone(new Rectangle(0, 0, pixelWidth, Math.Min(canvasHeight, (int)Math.Ceiling(y + 13f))), canvas.PixelFormat);
            }
        }

        private static int SectionCount(ReceiptSection section)
        {
            return section == null || section.items == null ? 0 : section.items.Count;
        }

        private static float DrawBusinessRow(Graphics g, string[] cells, float[] columns, Font font, Brush ink, float x, float y, float width, float gap)
        {
            float height = 0f;
            for (int i = 0; i < cells.Length; i++)
                height = Math.Max(height, MeasureWrappedHeight(g, cells[i], font, width * columns[i] - 6f));
            for (int i = 0; i < cells.Length; i++)
            {
                float colWidth = width * columns[i];
                using (var format = new StringFormat { Alignment = i < (cells.Length == 3 ? 1 : 2) ? StringAlignment.Near : StringAlignment.Far })
                    g.DrawString(cells[i] ?? "", font, ink, new RectangleF(x + 2f, y, colWidth - 6f, height + 3f), format);
                x += colWidth;
            }
            return y + height + gap;
        }

        private static Bitmap BuildAgendaDelivery(ReceiptDocument doc, int pixelWidth)
        {
            using (var measure = new Bitmap(pixelWidth, 1))
            using (var graphics = Graphics.FromImage(measure))
            {
                int height = (int)Math.Ceiling(DrawAgendaDelivery(graphics, doc, pixelWidth));
                if (height > 24000) throw new InvalidOperationException("A comanda excede o tamanho de impressão.");
                var result = new Bitmap(pixelWidth, height, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                using (var output = Graphics.FromImage(result))
                    DrawAgendaDelivery(output, doc, pixelWidth);
                return result;
            }
        }

        private static float DrawAgendaDelivery(Graphics graphics, ReceiptDocument doc, int pixelWidth)
        {
            bool boldLarge = string.Equals(doc.printModel, "bold-large", StringComparison.Ordinal);
            float margin = pixelWidth <= 384 ? 16f : 22f;
            float width = pixelWidth - margin * 2f;
            float bodySize = (pixelWidth <= 384 ? 15f : 18f) + (boldLarge ? 5f : 0f);
            float y = 18f;
            using (var ink = new SolidBrush(Color.Black))
            using (var title = new Font("Arial", bodySize + 7f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var heading = new Font("Arial", bodySize + 1f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var body = new Font("Arial", bodySize, boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var total = new Font("Arial", bodySize + 4f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var separator = new Pen(Color.Black, 1f))
            {
                graphics.Clear(Color.White);
                graphics.PageUnit = GraphicsUnit.Pixel;
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
                y = DrawCentered(graphics, doc.meta != null ? doc.meta.store : "", heading, ink, margin, y, width, 4f);
                y = DrawCentered(graphics, doc.title ?? "COMANDA DE ENTREGA", title, ink, margin, y, width, 8f);
                foreach (var section in doc.sections ?? new List<ReceiptPrintSection>())
                {
                    if (section == null) continue;
                    DrawSeparator(graphics, separator, margin, y, width); y += 8f;
                    y = DrawLeft(graphics, section.title, heading, ink, margin, y, width, 4f);
                    if (section.serviceRows != null && section.serviceRows.Count > 0)
                    {
                        foreach (var row in section.serviceRows)
                        {
                            if (row == null) continue;
                            y = DrawAgendaDeliveryValueRow(graphics, row.label, row.value, body, ink, margin, y, width, 3f);
                            foreach (string detail in row.details ?? new List<string>())
                                y = DrawLeft(graphics, detail, body, ink, margin + 8f, y, width - 8f, 3f);
                            y += 5f;
                        }
                        DrawSeparator(graphics, separator, margin, y, width); y += 8f;
                        y = DrawAgendaDeliveryValueRow(graphics, "TOTAL", section.formattedTotal, total, ink, margin, y, width, 4f);
                    }
                    else
                    {
                        foreach (string line in section.lines ?? new List<string>())
                            y = DrawLeft(graphics, line, body, ink, margin, y, width, 4f);
                    }
                    y += 7f;
                }
                DrawSeparator(graphics, separator, margin, y, width); y += 8f;
                if (doc.footer != null && doc.footer.lines != null)
                    foreach (string line in doc.footer.lines)
                        y = DrawCentered(graphics, line, body, ink, margin, y, width, 4f);
                return y + 14f;
            }
        }

        private static float DrawAgendaDeliveryValueRow(Graphics g, string label, string value, Font font, Brush ink, float x, float y, float width, float gap)
        {
            float rightWidth = Math.Min(width * .48f, Math.Max(width * .29f, g.MeasureString(value ?? "", font).Width + 10f));
            float leftWidth = width - rightWidth - 8f;
            float height = Math.Max(MeasureWrappedHeight(g, label, font, leftWidth), MeasureWrappedHeight(g, value, font, rightWidth));
            using (var left = new StringFormat { Alignment = StringAlignment.Near, Trimming = StringTrimming.Word })
            using (var right = new StringFormat { Alignment = StringAlignment.Far, Trimming = StringTrimming.Word })
            {
                g.DrawString(label ?? "", font, ink, new RectangleF(x, y, leftWidth, height + 3f), left);
                g.DrawString(value ?? "", font, ink, new RectangleF(x + width - rightWidth, y, rightWidth, height + 3f), right);
            }
            return y + height + gap;
        }

        private static Bitmap BuildAgendaComissoes(ReceiptDocument doc, int pixelWidth)
        {
            bool boldLarge = string.Equals(doc.printModel, "bold-large", StringComparison.Ordinal);
            int itemCount = doc.recebimentos != null && doc.recebimentos.items != null ? doc.recebimentos.items.Count : 0;
            int canvasHeight = Math.Max(260, 180 + (itemCount * 32));
            if (boldLarge) canvasHeight = 360 + (itemCount * 120);
            var canvas = new Bitmap(pixelWidth, canvasHeight, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
            int margin = pixelWidth <= 384 ? 16 : 22;
            float contentWidth = pixelWidth - (margin * 2);
            float y = 20f;
            using (var graphics = Graphics.FromImage(canvas))
            using (var black = new SolidBrush(Color.Black))
            using (var titleFont = new Font("Arial", (pixelWidth <= 384 ? 22f : 27f) + (boldLarge ? 5f : 0f), FontStyle.Bold, GraphicsUnit.Pixel))
            using (var bodyFont = new Font("Arial", (pixelWidth <= 384 ? 14f : 16f) + (boldLarge ? 5f : 0f), boldLarge ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
            using (var totalFont = new Font("Arial", (pixelWidth <= 384 ? 18f : 21f) + (boldLarge ? 5f : 0f), FontStyle.Bold, GraphicsUnit.Pixel))
            using (var separator = new Pen(Color.Black, 1f))
            {
                graphics.Clear(Color.White);
                graphics.PageUnit = GraphicsUnit.Pixel;
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.SingleBitPerPixelGridFit;
                y = DrawCentered(graphics, (doc.title ?? string.Empty).ToUpperInvariant(), FitFont(graphics, doc.title ?? string.Empty, titleFont, contentWidth), black, margin, y, contentWidth, 3f);
                string date = doc.meta != null ? (doc.meta.date ?? string.Empty) : string.Empty;
                if (!string.IsNullOrWhiteSpace(date)) y = DrawCentered(graphics, date, bodyFont, black, margin, y, contentWidth, 4f);
                DrawSeparator(graphics, separator, margin, y, contentWidth); y += 12f;
                if (doc.recebimentos != null && doc.recebimentos.items != null)
                {
                    foreach (var row in doc.recebimentos.items)
                    {
                        if (row == null) continue;
                        y = DrawValueRow(graphics, row.label ?? string.Empty, row.value ?? string.Empty, bodyFont, black, margin, y, contentWidth, 4f, boldLarge);
                    }
                }
                y += 2f; DrawSeparator(graphics, separator, margin, y, contentWidth); y += 11f;
                y = DrawValueRow(graphics, "TOTAL", doc.recebimentos != null ? (doc.recebimentos.formattedTotal ?? string.Empty) : string.Empty, totalFont, black, margin, y, contentWidth, 4f, boldLarge);
                if (boldLarge && y + 20f > canvas.Height) throw new InvalidOperationException("O relatório excede o tamanho de impressão; reduza o período.");
                int finalHeight = Math.Min(canvas.Height, Math.Max(220, (int)Math.Ceiling(y + 20f)));
                var result = new Bitmap(pixelWidth, finalHeight, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                using (var finalGraphics = Graphics.FromImage(result))
                {
                    finalGraphics.Clear(Color.White);
                    finalGraphics.DrawImageUnscaled(canvas, 0, 0);
                }
                canvas.Dispose();
                return result;
            }
        }

        private static List<string> BuildCustomerPhoneLines(ReceiptCustomer customer)
        {
            var lines = new List<string>();
            if (customer == null) return lines;
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string[] labels = new string[] { "Contato", "Celular", "Telefone", "Celular 2", "Telefone 2" };
            string[] values = new string[] { customer.contact, customer.celular, customer.telefone, customer.celular2, customer.telefone2 };
            for (int index = 0; index < values.Length; index++)
            {
                string value = (values[index] ?? string.Empty).Trim();
                if (value.Length == 0) continue;
                var normalized = new StringBuilder();
                foreach (char character in value) if (char.IsDigit(character)) normalized.Append(character);
                string key = normalized.Length > 0 ? normalized.ToString() : value;
                if (!seen.Add(key)) continue;
                lines.Add(labels[index] + ": " + value);
            }
            return lines;
        }

        private static string GroupAccessKey(string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return string.Empty;
            var source = new StringBuilder();
            foreach (char character in value) if (char.IsLetterOrDigit(character)) source.Append(character);
            var grouped = new StringBuilder();
            for (int index = 0; index < source.Length; index++)
            {
                if (index > 0 && index % 4 == 0) grouped.Append(' ');
                grouped.Append(source[index]);
            }
            return grouped.ToString();
        }

        private static float DrawQrImage(Graphics graphics, string value, float x, float y, float maxWidth)
        {
            if (string.IsNullOrWhiteSpace(value)) return y;
            string source = value.Trim();
            int comma = source.IndexOf(',');
            if (source.StartsWith("data:", StringComparison.OrdinalIgnoreCase) && comma >= 0) source = source.Substring(comma + 1);
            try
            {
                byte[] bytes = Convert.FromBase64String(source);
                using (var stream = new MemoryStream(bytes))
                using (var bitmap = new Bitmap(stream))
                {
                    float size = Math.Min(maxWidth * .58f, 280f);
                    var previousInterpolation = graphics.InterpolationMode;
                    var previousPixelOffset = graphics.PixelOffsetMode;
                    graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                    graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
                    graphics.DrawImage(bitmap, x + ((maxWidth - size) / 2f), y, size, size);
                    graphics.InterpolationMode = previousInterpolation;
                    graphics.PixelOffsetMode = previousPixelOffset;
                    return y + size + 5f;
                }
            }
            catch
            {
                return y;
            }
        }

        private static Font FitFont(Graphics graphics, string text, Font source, float width)
        {
            if (string.IsNullOrWhiteSpace(text)) return source;
            float size = source.Size;
            while (size > 18f)
            {
                using (var probe = new Font(source.FontFamily, size, source.Style, GraphicsUnit.Pixel))
                {
                    if (graphics.MeasureString(text.ToUpperInvariant(), probe).Width <= width) break;
                }
                size -= 1f;
            }
            if (Math.Abs(size - source.Size) < .1f) return source;
            return new Font(source.FontFamily, size, source.Style, GraphicsUnit.Pixel);
        }

        private static float DrawCentered(Graphics g, string text, Font font, Brush brush, float x, float y, float width, float gap)
        {
            if (string.IsNullOrWhiteSpace(text)) return y;
            using (var format = new StringFormat())
            {
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Near;
                format.Trimming = StringTrimming.Word;
                SizeF measured = g.MeasureString(text, font, new SizeF(width, 1000f), format);
                g.DrawString(text, font, brush, new RectangleF(x, y, width, measured.Height + 3f), format);
                return y + measured.Height + gap;
            }
        }

        private static float DrawLeft(Graphics g, string text, Font font, Brush brush, float x, float y, float width, float gap)
        {
            if (string.IsNullOrWhiteSpace(text)) return y;
            using (var format = new StringFormat())
            {
                format.Alignment = StringAlignment.Near;
                format.Trimming = StringTrimming.Word;
                SizeF measured = g.MeasureString(text, font, new SizeF(width, 1000f), format);
                g.DrawString(text, font, brush, new RectangleF(x, y, width, measured.Height + 3f), format);
                return y + measured.Height + gap;
            }
        }

        private static float DrawValueRow(Graphics g, string label, string value, Font font, Brush brush, float x, float y, float width, float gap, bool wrap = false)
        {
            using (var left = new StringFormat())
            using (var right = new StringFormat())
            {
                left.Alignment = StringAlignment.Near;
                right.Alignment = StringAlignment.Far;
                float height = g.MeasureString("Ag", font).Height;
                float leftWidth = width * (wrap ? .53f : .58f);
                if (wrap) height = Math.Max(MeasureWrappedHeight(g, label, font, leftWidth), MeasureWrappedHeight(g, value, font, width * .45f));
                g.DrawString(label ?? string.Empty, font, brush, new RectangleF(x, y, leftWidth, height + 3f), left);
                g.DrawString(value ?? string.Empty, font, brush, new RectangleF(x + width * .55f, y, width * .45f, height + 3f), right);
                return y + height + gap;
            }
        }

        private static void DrawSeparator(Graphics g, Pen pen, float x, float y, float width)
        {
            g.DrawLine(pen, x, y, x + width, y);
        }

        private static float MeasureWrappedHeight(Graphics g, string text, Font font, float width)
        {
            if (string.IsNullOrWhiteSpace(text)) return g.MeasureString("Ag", font).Height;
            using (var format = new StringFormat())
            {
                format.Trimming = StringTrimming.Word;
                return g.MeasureString(text, font, new SizeF(Math.Max(10f, width), 1000f), format).Height;
            }
        }

        private static void DrawTableRow(Graphics g, string[] cells, Font font, Brush brush, float x, float y, float totalWidth, float[] widths, float height, bool header)
        {
            float cursor = x;
            for (int i = 0; i < cells.Length && i < widths.Length; i++)
            {
                float cellWidth = totalWidth * widths[i];
                using (var format = new StringFormat())
                {
                    format.LineAlignment = StringAlignment.Near;
                    format.Trimming = StringTrimming.Word;
                    format.Alignment = i >= 2 && i != 3 ? StringAlignment.Far : (i == 3 ? StringAlignment.Center : StringAlignment.Near);
                    g.DrawString(cells[i] ?? string.Empty, font, brush, new RectangleF(cursor + 1f, y, Math.Max(2f, cellWidth - 3f), height), format);
                }
                cursor += cellWidth;
            }
        }

        private static string StripCurrency(string value)
        {
            string text = (value ?? string.Empty).Trim();
            return text.StartsWith("R$", StringComparison.OrdinalIgnoreCase) ? text.Substring(2).Trim() : text;
        }

        private static float DrawCode39(Graphics g, string raw, Brush brush, float x, float y, float maxWidth, float height)
        {
            string value = "*" + (raw ?? string.Empty).Trim().ToUpperInvariant() + "*";
            var patterns = new List<string>();
            int units = 0;
            foreach (char ch in value)
            {
                string pattern;
                if (!Code39Patterns.TryGetValue(ch, out pattern)) continue;
                patterns.Add(pattern);
                foreach (char part in pattern) units += part == 'w' ? 3 : 1;
                units += 1;
            }
            if (patterns.Count == 0 || units <= 0) return y;
            float unit = Math.Max(1f, (float)Math.Floor(maxWidth / units));
            float barcodeWidth = units * unit;
            float cursor = x + ((maxWidth - barcodeWidth) / 2f);
            foreach (string pattern in patterns)
            {
                for (int i = 0; i < pattern.Length; i++)
                {
                    float partWidth = (pattern[i] == 'w' ? 3f : 1f) * unit;
                    if ((i % 2) == 0) g.FillRectangle(brush, cursor, y, partWidth, height);
                    cursor += partWidth;
                }
                cursor += unit;
            }
            return y + height;
        }
    }

    public enum TextAlign : byte
    {
        Left = 0,
        Center = 1,
        Right = 2
    }

    public class CodePageInfo
    {
        public int DotNetCodePage { get; set; }
        public int EscPosCode { get; set; }

        public static CodePageInfo Resolve(string value)
        {
            var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
            switch (normalized)
            {
                case "cp850":
                case "850":
                    return new CodePageInfo { DotNetCodePage = 850, EscPosCode = 2 };
                case "cp1252":
                case "1252":
                    return new CodePageInfo { DotNetCodePage = 1252, EscPosCode = 16 };
                case "cp437":
                case "437":
                    return new CodePageInfo { DotNetCodePage = 437, EscPosCode = 0 };
                case "cp860":
                case "860":
                default:
                    return new CodePageInfo { DotNetCodePage = 860, EscPosCode = 3 };
            }
        }
    }

    public class Logger
    {
        private readonly object Lock = new object();
        private readonly string LogPath;
        private readonly string ErrPath;

        public Logger(string baseDir)
        {
            LogPath = Path.Combine(baseDir, "agent.log");
            ErrPath = Path.Combine(baseDir, "agent.err");
        }

        public void Info(string message)
        {
            Write(LogPath, message);
            Console.WriteLine(message);
        }

        public void Error(string message)
        {
            Write(ErrPath, message);
            Console.Error.WriteLine(message);
        }

        private void Write(string path, string message)
        {
            string line = string.Format("[{0}] {1}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), message);
            try
            {
                lock (Lock)
                {
                    using (var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                    using (var writer = new StreamWriter(stream, Encoding.UTF8))
                    {
                        writer.WriteLine(line);
                    }
                }
            }
            catch
            {
            }
        }
    }

    public class RawPrinterHelper
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
        public class DOCINFOA
        {
            [MarshalAs(UnmanagedType.LPStr)]
            public string pDocName;
            [MarshalAs(UnmanagedType.LPStr)]
            public string pOutputFile;
            [MarshalAs(UnmanagedType.LPStr)]
            public string pDataType;
        }

        [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
        public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

        [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
        public static extern bool ClosePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
        public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFOA di);

        [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
        public static extern bool EndDocPrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
        public static extern bool StartPagePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
        public static extern bool EndPagePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
        public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

        public static bool SendBytesToPrinter(string printerName, byte[] bytes)
        {
            if (string.IsNullOrWhiteSpace(printerName) || bytes == null || bytes.Length == 0)
            {
                return false;
            }

            IntPtr hPrinter = IntPtr.Zero;
            DOCINFOA di = new DOCINFOA
            {
                pDocName = "PDV Receipt",
                pDataType = "RAW"
            };

            bool success = false;
            try
            {
                if (!OpenPrinter(printerName.Normalize(), out hPrinter, IntPtr.Zero))
                {
                    return false;
                }

                if (!StartDocPrinter(hPrinter, 1, di))
                {
                    return false;
                }

                if (!StartPagePrinter(hPrinter))
                {
                    return false;
                }

                IntPtr unmanagedBytes = Marshal.AllocHGlobal(bytes.Length);
                Marshal.Copy(bytes, 0, unmanagedBytes, bytes.Length);
                int written;
                success = WritePrinter(hPrinter, unmanagedBytes, bytes.Length, out written);
                Marshal.FreeHGlobal(unmanagedBytes);

                EndPagePrinter(hPrinter);
                EndDocPrinter(hPrinter);
            }
            finally
            {
                ClosePrinter(hPrinter);
            }

            return success;
        }
    }
}
