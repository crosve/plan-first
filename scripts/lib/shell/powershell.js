'use strict';
/** PowerShell-specific cmdlets. */


function classifyPs(name, args) {
  const PS_READ = new Set(['get-childitem', 'gci', 'dir', 'get-content', 'gc', 'type', 'select-string', 'sls', 'get-location', 'gl', 'get-item', 'gi', 'get-itemproperty', 'test-path', 'measure-object', 'measure', 'select-object', 'select', 'sort-object', 'where-object', 'where', '?', 'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'out-string', 'write-output', 'write-host', 'get-command', 'gcm', 'resolve-path', 'rvpa', 'get-date', 'get-filehash', 'compare-object', 'get-process', 'gps', 'split-path', 'join-path', 'convertfrom-json', 'convertto-json', 'get-help', 'get-member', 'gm', 'get-alias', 'out-host', 'out-null', 'get-psdrive', 'get-acl', 'get-service']);
  if (PS_READ.has(name)) return { cat: 'read' };
  if (['remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir', 'rm'].includes(name)) {
    const recursive = args.some((a) => /^-r(e(c(u(r(s(e)?)?)?)?)?)?(:.*)?$/i.test(a) || /^\/s$/i.test(a));
    return recursive ? { cat: 'build', risky: 'Remove-Item -Recurse permanently removes folders' } : { cat: 'build' };
  }
  if (['format-volume', 'clear-disk', 'initialize-disk', 'remove-partition'].includes(name)) return { cat: 'build', risky: `${name} erases a disk` };
  return null;
}

module.exports = { classifyPs };
