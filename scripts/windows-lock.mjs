// Only for the throw-away branch: lock and vendor with the real CLI and a repository over file://.
// Usage: node scripts/windows-lock.mjs local | long | write <folder> | read <folder>
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const register = import.meta.resolve('@swc-node/register/esm-register');
const cli = join(root, 'packages', 'cli', 'src', 'cli.ts');
const LOCK = 'promptscript.lock';
const REPOSITORIES = ['repo', 'repo.git'];
const VENDOR = '.promptscript/vendor';
const RULES = `${VENDOR}/git.test/org/repo/skills/review/references/rules.md`;
const [, , mode, folder] = process.argv;
let failures = 0;

function check(name, isOk, detail = '') {
  console.log(`${isOk ? 'ok  ' : 'FAIL'} ${name}`);
  if (!isOk) {
    failures += 1;
    if (detail) console.log(detail);
  }
}

mkdirSync(join(root, 'tmp-lock'), { recursive: true });
// Inside the repository, because the loader is looked up from the current folder
const work = mkdtempSync(join(root, 'tmp-lock', 'run-'));
const home = join(work, 'home');
const served = join(work, 'served');
mkdirSync(home);
mkdirSync(served);

// The same commits on every system: fixed names, dates and line endings
const DATE = '2026-01-01T00:00:00Z';
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  NO_COLOR: '1',
  SWC_NODE_PROJECT: join(root, 'tsconfig.base.json'),
  GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
  GIT_AUTHOR_DATE: DATE,
  GIT_COMMITTER_DATE: DATE,
};
writeFileSync(
  join(home, '.gitconfig'),
  `[url "${pathToFileURL(served).href}/"]\n  insteadOf = https://git.test/\n` +
    '[user]\n  name = t\n  email = t@t.invalid\n[init]\n  defaultBranch = main\n'
);

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf-8', stdio: 'pipe' }).trim();
}

function prs(cwd, args, expected = 0) {
  const child = spawnSync(process.execPath, ['--import', register, cli, ...args], {
    cwd,
    encoding: 'utf-8',
    input: '',
    env,
  });
  const output = `${child.stdout}${child.stderr}`.trimEnd();
  console.log(`\n$ prs ${args.join(' ')}   (exit ${child.status})\n${output}`);
  check(`prs ${args.join(' ')} exits with ${expected}`, child.status === expected);
  return output;
}

function write(cwd, path, content) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
}

/** Git writes read-only files, which Windows does not delete. */
function remove(path) {
  if (!existsSync(path)) return;
  for (const entry of readdirSync(path, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o666);
  }
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const text = (cwd, path) => readFileSync(join(cwd, path), 'utf-8');

/** Path and hash of each file, with slashes. */
function filesOf(cwd, skip = () => false) {
  const files = {};
  if (!existsSync(cwd)) return files;
  for (const entry of readdirSync(cwd, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = relative(cwd, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (skip(path)) continue;
    const content = entry.isFile() ? readFileSync(join(cwd, path)) : 'link';
    files[path] = createHash('sha256').update(content).digest('hex').slice(0, 12);
  }
  return files;
}

function sameFiles(name, actual, wanted) {
  const paths = [...new Set([...Object.keys(actual), ...Object.keys(wanted)])].sort();
  const other = paths.filter((path) => actual[path] !== wanted[path]);
  check(name, other.length === 0 && paths.length > 0, `     differ: ${other.join(', ')}`);
}

/** The time of the lock and the line endings of the checkout can differ. */
const portable = (lockfile) =>
  lockfile.replaceAll('\r\n', '\n').replaceAll(/lockedAt: .*/g, 'lockedAt');

const outputsOf = (cwd) => filesOf(join(cwd, '.claude'));
const vendorOf = (cwd) => filesOf(join(cwd, VENDOR), (path) => path.includes('.promptscript-git/'));
const clearHome = () => remove(join(home, '.promptscript'));

const skill = (body) =>
  '---\nname: review\ndescription: Review\nreferences:\n  - references/rules.md\n---\n\n' +
  `${body}\n`;

/** Version 1.0.0 has LF and CRLF files, a script, a folder in a folder and a letter with an accent. */
function createRepository(withLink) {
  git(served, 'init', '--quiet', 'work');
  // With and without .git, as hosting services serve it
  for (const name of REPOSITORIES) git(served, 'init', '--quiet', '--bare', `org/${name}`);
  const source = join(served, 'work');
  git(source, 'config', 'core.autocrlf', 'false');
  write(source, 'base.prs', '@meta { id: "base" syntax: "1.0.0" }\n@standards { code: ["ONE"] }\n');
  write(source, 'team/base.prs', '@meta { id: "team" syntax: "1.0.0" }\n@context { a: "ONE" }\n');
  write(source, 'skills/review/SKILL.md', skill('Text one.'));
  write(source, 'skills/review/references/rules.md', '# Rules\n\nRule one.\n');
  write(source, 'skills/review/references/deep/windows.md', 'Line one.\r\nLine two.\r\n');
  write(source, 'skills/review/references/\u00fcber.md', 'Accent.\n');
  write(source, 'skills/review/scripts/run.sh', '#!/bin/sh\necho run\n');
  git(source, 'add', '.');
  git(source, 'update-index', '--chmod=+x', 'skills/review/scripts/run.sh');
  if (withLink) {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: source,
      env,
      input: 'base.prs',
      encoding: 'utf-8',
    }).trim();
    git(source, 'update-index', '--add', '--cacheinfo', `120000,${blob},link.prs`);
  }
  return publish('v1.0.0');
}

function publish(tag) {
  const source = join(served, 'work');
  git(source, 'commit', '--quiet', '-m', tag);
  git(source, 'tag', tag);
  for (const name of REPOSITORIES) {
    git(source, 'push', '--quiet', '--tags', join(served, 'org', name), 'HEAD:main');
  }
  return git(source, 'rev-parse', 'HEAD');
}

function publishSecond() {
  const source = join(served, 'work');
  write(source, 'base.prs', '@meta { id: "base" syntax: "1.0.0" }\n@standards { code: ["TWO"] }\n');
  write(source, 'team/base.prs', '@meta { id: "team" syntax: "1.0.0" }\n@context { a: "TWO" }\n');
  write(source, 'skills/review/SKILL.md', skill('Text two.'));
  write(source, 'skills/review/references/rules.md', '# Rules\n\nRule two.\n');
  git(
    source,
    'add',
    'base.prs',
    'team',
    'skills/review/SKILL.md',
    'skills/review/references/rules.md'
  );
  return publish('v1.1.0');
}

function createProject(cwd, version) {
  mkdirSync(cwd, { recursive: true });
  write(
    cwd,
    'promptscript.yaml',
    "id: t\nsyntax: '1.0.0'\nincludePromptScriptSkill: false\n" +
      "registries:\n  '@r': https://git.test/org/repo\noutput:\n  markers: static\ntargets:\n  - claude\n"
  );
  write(
    cwd,
    '.promptscript/project.prs',
    '@meta { id: "p" syntax: "1.0.0" }\n' +
      `@inherit @r/base@${version}\n@use git.test/org/repo/skills/review@${version}\n`
  );
}

function hideRepository(action) {
  clearHome();
  renameSync(join(served, 'org'), join(served, 'gone'));
  try {
    action();
  } finally {
    renameSync(join(served, 'gone'), join(served, 'org'));
  }
}

const rebuilt = (cwd) => {
  remove(join(cwd, '.claude'));
  rmSync(join(cwd, 'CLAUDE.md'), { force: true });
};

function local() {
  const first = createRepository(false);
  const cwd = join(work, 'project');
  createProject(cwd, '^1.0.0');

  prs(cwd, ['lock']);
  const lockfile = text(cwd, LOCK);
  console.log(lockfile);
  check('the lockfile has the commit', lockfile.includes(first));
  check('the lockfile has no backslash and no CR', !/\\(?!0)|\r/.test(lockfile));
  prs(cwd, ['lock']);
  check('a second lock changes nothing', text(cwd, LOCK) === lockfile);
  prs(cwd, ['compile']);
  const outputs = outputsOf(cwd);
  console.log(Object.keys(outputs).join('\n'));
  check('the output has the inherited text', text(cwd, 'CLAUDE.md').includes('ONE'));
  check(
    'the output has the reference files',
    ['rules.md', 'deep/windows.md', '\u00fcber.md'].every(
      (name) => outputs[`skills/review/references/${name}`]
    )
  );
  prs(cwd, ['compile', '--check']);

  prs(cwd, ['vendor', 'sync']);
  prs(cwd, ['vendor', 'check']);
  hideRepository(() => {
    rebuilt(cwd);
    prs(cwd, ['compile']);
    sameFiles('offline compile gives the same files', outputsOf(cwd), outputs);
  });

  const rules = text(cwd, RULES);
  write(cwd, RULES, `${rules}Mine.\n`);
  prs(cwd, ['vendor', 'check'], 1);
  hideRepository(() => prs(cwd, ['compile'], 1));
  write(cwd, RULES, rules);
  prs(cwd, ['vendor', 'check']);

  const second = publishSecond();
  prs(cwd, ['lock']);
  check('lock without --update keeps the commit', text(cwd, LOCK) === lockfile);
  prs(cwd, ['lock', '--update']);
  check('lock --update takes the new commit', text(cwd, LOCK).includes(second));
  prs(cwd, ['vendor', 'check'], 1);
  prs(cwd, ['vendor', 'sync']);
  prs(cwd, ['vendor', 'check']);
  prs(cwd, ['compile']);
  check('the output has the new text', text(cwd, 'CLAUDE.md').includes('TWO'));
  check(
    'the skill has the new text',
    text(cwd, '.claude/skills/review/SKILL.md').includes('Text two.')
  );
  check(
    'nothing unfinished is left',
    !readdirSync(join(cwd, '.promptscript')).some((n) => /stage|backup|tmp/.test(n))
  );

  const pulled = join(work, 'pull');
  mkdirSync(pulled);
  write(
    pulled,
    'promptscript.yaml',
    "id: t\nsyntax: '1.0.0'\ninherit: '@team/base'\n" +
      'registry:\n  git:\n    url: https://git.test/org/repo\n    ref: v1.0.0\ntargets:\n  - claude\n'
  );
  prs(pulled, ['pull']);
  const target = '.promptscript/.inherited/team/base.prs';
  const wanted = '@meta { id: "team" syntax: "1.0.0" }\n@context { a: "ONE" }\n';
  check(
    'pull writes the file with LF',
    existsSync(join(pulled, target)) && text(pulled, target) === wanted
  );
  prs(pulled, ['pull', '--force', '--tag', 'v1.1.0']);
  check('pull --tag writes the new file', text(pulled, target) === wanted.replace('ONE', 'TWO'));
}

/** A path of exactly this length, in folders of 40 characters. */
function longPath(length) {
  const name = '/base.prs';
  let path = 'long';
  while (path.length + name.length < length) {
    const rest = length - path.length - name.length - 1;
    path += rest > 42 ? `/${'a'.repeat(40)}` : `/${'b'.repeat(rest)}`;
  }
  return path + name;
}

function long() {
  git(served, 'init', '--quiet', 'work');
  for (const name of REPOSITORIES) git(served, 'init', '--quiet', '--bare', `org/${name}`);
  const source = join(served, 'work');
  // Only here, so that the commands of the CLI do not get it from the test
  git(source, 'config', 'core.longpaths', 'true');
  const paths = [longPath(200), longPath(230)];
  check(
    'the paths have 200 and 230 characters',
    paths.map((path) => path.length).join() === '200,230'
  );
  write(source, paths[0], '@meta { id: "a" syntax: "1.0.0" }\n@standards { code: ["LONG-200"] }\n');
  write(source, paths[1], '@meta { id: "b" syntax: "1.0.0" }\n@restrictions { - "LONG-230" }\n');
  git(source, 'add', '.');
  publish('v1.0.0');

  const cwd = join(work, 'project');
  createProject(cwd, 'v1.0.0');
  const [first, second] = paths.map((path) => path.replace(/\.prs$/, ''));
  write(
    cwd,
    '.promptscript/project.prs',
    `@meta { id: "p" syntax: "1.0.0" }\n@inherit @r/${first}@v1.0.0\n@use @r/${second}@v1.0.0\n`
  );
  const isComplete = () => {
    const file = join(cwd, 'CLAUDE.md');
    const output = existsSync(file) ? readFileSync(file, 'utf-8') : '';
    return output.includes('LONG-200') && output.includes('LONG-230');
  };
  prs(cwd, ['compile']);
  check('compile without a lockfile has both texts', isComplete());
  prs(cwd, ['lock']);
  clearHome();
  rebuilt(cwd);
  prs(cwd, ['compile']);
  check('compile from the lockfile has both texts', isComplete());
  prs(cwd, ['compile', '--check']);
  prs(cwd, ['vendor', 'sync']);
  prs(cwd, ['vendor', 'check']);
  hideRepository(() => {
    rebuilt(cwd);
    prs(cwd, ['compile']);
    check('offline compile has both texts', isComplete());
  });
}

/** A project of this system, for the other one. One repository has a link and one has none. */
function writeShared() {
  for (const name of ['plain', 'link']) {
    remove(served);
    mkdirSync(served);
    clearHome();
    const commit = createRepository(name === 'link');
    const cwd = join(work, name);
    createProject(cwd, 'v1.0.0');
    prs(cwd, ['lock']);
    prs(cwd, ['compile']);
    prs(cwd, ['vendor', 'sync']);
    prs(cwd, ['vendor', 'check']);
    write(cwd, 'commit.txt', commit);
    // As a team shares it
    git(cwd, 'init', '--quiet');
    git(cwd, 'add', '--all');
    git(cwd, 'commit', '--quiet', '-m', 'project');
    // A bundle, because an artifact leaves out empty folders
    mkdirSync(resolve(folder), { recursive: true });
    git(cwd, 'bundle', 'create', join(resolve(folder), `${name}.bundle`), 'HEAD', 'main');
  }
}

function readShared() {
  for (const name of ['plain', 'link']) {
    for (const crlf of ['false', 'true']) {
      const title = `${name}, core.autocrlf=${crlf}`;
      console.log(`\n######## ${title}`);
      const check2 = (what, ...rest) => check(`${title}: ${what}`, ...rest);
      remove(served);
      mkdirSync(served);
      clearHome();
      const commit = createRepository(name === 'link');
      const theirs = join(work, `${name}-${crlf}`);
      git(
        work,
        'clone',
        '--quiet',
        '-c',
        `core.autocrlf=${crlf}`,
        join(resolve(folder), `${name}.bundle`),
        theirs
      );
      // The same project made on this system
      const ours = join(work, `${name}-${crlf}-ours`);
      createProject(ours, 'v1.0.0');
      prs(ours, ['lock']);
      prs(ours, ['compile']);
      check2('the same commit on both systems', text(theirs, 'commit.txt') === commit);
      const lockfile = text(theirs, LOCK);
      check2(
        'the same lockfile on both systems',
        portable(lockfile) === portable(text(ours, LOCK)),
        `${lockfile}\n----\n${text(ours, LOCK)}`
      );
      // By content: a plain status also names files of which only the size has changed
      const changes = () => {
        git(theirs, 'add', '--all');
        const names = git(theirs, 'diff', '--cached', '--name-only').split('\n');
        return names.filter((path) => path && !path.includes('.promptscript-git/')).join('\n');
      };
      check2('the clone has no changes', changes() === '', changes());

      console.log('\n-- the vendored files as cloned');
      prs(theirs, ['vendor', 'check']);
      hideRepository(() => prs(theirs, ['compile', '--check']));
      // Git does not commit the empty folder, and without it nothing else can be seen
      mkdirSync(join(theirs, VENDOR, 'git.test/org/repo/.promptscript-git/refs'), {
        recursive: true,
      });
      console.log('\n-- the vendored files with the folder refs');
      prs(theirs, ['vendor', 'check']);
      hideRepository(() => prs(theirs, ['compile', '--check']));
      prs(theirs, ['lock']);
      check2('lock changes nothing', portable(text(theirs, LOCK)) === portable(lockfile));
      // Without the vendored copy, so the lockfile is checked against the repository
      remove(join(theirs, VENDOR));
      rebuilt(theirs);
      prs(theirs, ['compile']);
      sameFiles(`${title}: the same output files`, outputsOf(theirs), outputsOf(ours));
      prs(theirs, ['vendor', 'sync']);
      prs(ours, ['vendor', 'sync']);
      sameFiles(`${title}: the same vendored files`, vendorOf(theirs), vendorOf(ours));
      check2('compile and vendor sync change nothing for Git', changes() === '', changes());
    }
  }
}

if (mode === 'write') writeShared();
else if (mode === 'read') readShared();
else if (mode === 'long') long();
else local();
remove(work);
console.log(`\n${failures} failed`);
process.exitCode = failures === 0 ? 0 : 1;
