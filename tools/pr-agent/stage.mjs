// Staging, by name. What the model changed is what `git status` lists (it leaves out whatever .gitignore names, node_modules among it); a path inside any node_modules folder is dropped
// here whatever .gitignore says, and the rest are added one at a time, by exact name.
// A pathspec like ':(exclude)node_modules' is not used: when .gitignore names node_modules, `git add` stages the other files and then EXITS 1 ("The following paths are ignored by one of
// your .gitignore files"). That is what stopped the first test-gap run that passed every gate from opening its pull request: the test was written and had been checked, and no PR came.
// `git` is a function that runs git in the checkout and returns { status, stdout, stderr } (the gates' and the delivery's both do).
export const IN_NODE_MODULES = /(^|\/)node_modules(\/|$)/;
const CHUNK = 400;   // names per `git add`, so a change that touches very many files cannot overrun the command line

export function changedPaths(git) {
  const r = git('status', '--porcelain', '-z', '--untracked-files=all', '--no-renames');   // -z: names are not quoted; --no-renames: one entry per path
  const names = new Set();
  for (const e of String(r.stdout || '').split('\0')) { const p = e.slice(3); if (e.length > 3 && !IN_NODE_MODULES.test(p)) names.add(p); }
  return [...names];
}

export function stageChanged(git) {
  const paths = changedPaths(git);
  for (let i = 0; i < paths.length; i += CHUNK) {
    const r = git('--literal-pathspecs', 'add', '-A', '--', ...paths.slice(i, i + CHUNK));   // literal: a file called ':(exclude)x' or 'a*' is that file, not a pattern
    if (r.status !== 0) return { ok: false, paths, error: String(r.stderr || '').trim().slice(0, 300) };
  }
  return { ok: true, paths };
}
