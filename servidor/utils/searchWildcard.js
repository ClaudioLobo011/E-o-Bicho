'use strict';

// Literal text in each alternative is escaped; only '*' and '+' have
// operators' meaning. Empty alternatives do not broaden a query.
const escape=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function wildcardRegex(value){
  const branches=String(value??'').split('+').map(term=>term.trim()).filter(term=>term.replace(/[\s*]/g,''));
  return new RegExp(branches.map(term=>term.split('*').map(escape).join('.*')).join('|')||'(?:)','i');
}
module.exports={wildcardRegex};
