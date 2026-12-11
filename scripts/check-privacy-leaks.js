#!/usr/bin/env node
/**
 * Privacy guard: keep personal paths and credentials out of the published
 * repository (moponer/Crane is public, so anything committed is world-readable).
 *
 * Default mode scans the staged content that is about to be committed, which is
 * what the pre-commit hook uses. `--all` scans every tracked file (tree audit).
 *
 *   node scripts/check-privacy-leaks.js              # staged files
 *   node scripts/check-privacy-leaks.js --all        # all tracked files
 *   node scripts/check-privacy-leaks.js --strict     # warnings fail too
 *   node scripts/check-privacy-leaks.js --warn-only  # never fail
 *   node scripts/check-privacy-leaks.js --self-test
 *
 * Blocking rules: this machine's account names, non-ASCII user names, personal
 * drive paths (AppData, 下载, project roots), credentials, webhooks, personal
 * emails, sensitive file names. Unknown `C:\Users\<name>` / `/home/<name>`
 * paths only warn, because plenty of tests use fixture names.
 *
 * Placeholders such as <仓库根>, C:\Users\dev, example.com, REPLACE and lines
 * carrying `privacy-ignore` are accepted.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8',
}).trim();
const SELF = path.resolve(__filename);

const MAX_FILE_BYTES = 512 * 1024;
const MAX_LINE_CHARS = 2000;
const BINARY_PROBE_BYTES = 8192;

/** Fixture names that appear throughout the tests and upstream sources. */
const GENERIC_USER_NAMES = new Set([
  'me',
  'user',
  'users',
  'username',
  'you',
  'dev',
  'developer',
  'test',
  'tester',
  'name',
  'someone',
  'example',
  'public',
  'runner',
  'goose',
  'crane',
  'alice',
  'bob',
  'carol',
  'o',
  'johannes',
  'mnovich',
  'admin',
]);

/** Account names of the machine running the check, plus their profile dirs. */
function localUserNames() {
  const names = new Set();
  const add = (value) => {
    if (!value) return;
    const base = path.basename(String(value).replace(/[\\/]+$/, ''));
    if (base && base.length > 1) names.add(base.toLowerCase());
  };
  try {
    add(os.userInfo().username);
  } catch {
    /* ignore */
  }
  add(process.env.USERNAME);
  add(process.env.USER);
  add(process.env.USERPROFILE);
  add(process.env.HOME);
  return names;
}

const LOCAL_USERS = localUserNames();

const EMAIL_DOMAIN_ALLOW = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.invalid',
  'localhost',
  'users.noreply.github.com',
]);

/** Only these providers indicate a personal mailbox; other domains are fixtures. */
const PERSONAL_EMAIL_PROVIDERS = new Set([
  'qq.com',
  'foxmail.com',
  '163.com',
  '126.com',
  'sina.com',
  'sohu.com',
  'aliyun.com',
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
]);

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i;

const SCP_HOST_ALLOW = new Set(['github.com', 'gitee.com', 'gitlab.com', 'bitbucket.org']);

/** Placeholder / documentation markers, checked against the matched text. */
const PLACEHOLDER =
  /<[^<>\n]{0,80}>|\{\{[^}\n]{0,80}\}\}|\$\{|%[A-Za-z_]+%|\$env:|\bREPLACE\b|\bplaceholder\b|\byour[-_ ]?(?:user|name|path|key|token|email)\b|\bexample\b|\bdummy\b|\bfake\b/i;

const ASSET_TLD =
  /\.(?:png|jpe?g|gif|svg|webp|ico|icns|json|ya?ml|toml|ts|tsx|js|mjs|cjs|css|md|txt|exe|dll|node|wasm)$/i;

const SKIP_PATH =
  /(^|\/)(?:node_modules|\.git|out|target|vendor|dist|coverage|test-results|\.vite|\.vite-temp)(\/|$)/;

const PERSONAL_DRIVE_SEGMENTS = /(spiker|下载|tmp-rustc|WorkBuddy|AppData|ProgramData)/i;

function trimSample(text, keep = 24) {
  const flat = text.trim().replace(/\s+/g, ' ');
  return flat.length <= keep ? flat : `${flat.slice(0, keep)}…`;
}

/** error = blocks the commit, warn = informational only. */
function classifyUserName(name) {
  const lower = name.toLowerCase();
  if (GENERIC_USER_NAMES.has(lower)) return null;
  if (LOCAL_USERS.has(lower)) return 'error';
  if (/[^\x20-\x7E]/.test(name)) return 'error'; // non-ASCII account names are personal
  return 'warn';
}

const RULES = [
  {
    id: 'private-key',
    hint: '私钥正文不要入库，改用本地未跟踪文件或环境变量',
    skipPath: /^engine\/goose\//, // upstream test fixtures live there
    scan: (line) => {
      const m = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.exec(line);
      return m ? [{ sample: m[0], severity: 'error' }] : [];
    },
  },
  {
    id: 'credential-token',
    hint: '疑似真实 token，改用占位符或环境变量',
    scan: (line) => {
      const patterns = [
        /\bgh[pousr]_[A-Za-z0-9]{20,}/,
        /\bgithub_pat_[A-Za-z0-9_]{20,}/,
        /\bsk-[A-Za-z0-9_-]{20,}/,
        /\bAKIA[0-9A-Z]{16}\b/,
        /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
        /\bglpat-[A-Za-z0-9_-]{16,}/,
        /\bAIza[0-9A-Za-z_-]{30,}/,
        /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}/,
      ];
      for (const pattern of patterns) {
        const m = pattern.exec(line);
        if (m && !PLACEHOLDER.test(m[0])) return [{ sample: trimSample(m[0]), severity: 'error' }];
      }
      return [];
    },
  },
  {
    id: 'webhook-secret',
    hint: '真实 webhook 地址入库等于公开凭据，改用占位 URL',
    scan: (line) => {
      const patterns = [
        /oapi\.dingtalk\.com\/robot\/send\?access_token=[A-Za-z0-9]{16,}/,
        /open\.(?:feishu|lu\w*)\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{16,}/,
        /hooks\.slack\.com\/services\/[A-Z0-9]{8,}\/[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}/,
        /qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9-]{16,}/,
        /api\.telegram\.org\/bot\d{6,}:[A-Za-z0-9_-]{30,}/,
      ];
      for (const pattern of patterns) {
        const m = pattern.exec(line);
        if (m && !PLACEHOLDER.test(m[0])) return [{ sample: trimSample(m[0]), severity: 'error' }];
      }
      return [];
    },
  },
  {
    id: 'url-credentials',
    hint: 'URL 内嵌账号密码属于凭据，改用环境变量',
    skipPath: /^engine\/goose\//,
    scan: (line) => {
      const m = /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@([A-Za-z0-9.-]+)/i.exec(line);
      if (!m) return [];
      const host = m[1].toLowerCase();
      if (LOOPBACK_HOST.test(host)) return []; // local dev database / service
      if (/(^|\.)example\.(com|org|invalid)$/.test(host)) return [];
      if (PLACEHOLDER.test(m[0])) return [];
      return [{ sample: trimSample(m[0]), severity: 'error' }];
    },
  },
  {
    id: 'windows-user-path',
    hint: '本机用户名不要入库，改用 C:\\Users\\<user> 这类占位',
    scan: (line) => {
      const hits = [];
      const re = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"'`()<>,;]+)/g;
      let m;
      const normalized = line.replace(/\\\\/g, '\\');
      while ((m = re.exec(normalized))) {
        const severity = classifyUserName(m[1]);
        if (!severity) continue;
        hits.push({ sample: trimSample(m[0].trim()), severity });
        break;
      }
      return hits;
    },
  },
  {
    id: 'posix-home-path',
    hint: '本机用户名不要入库，改用 /home/<user> 这类占位',
    scan: (line) => {
      const hits = [];
      const re = /(?:^|[\s"'`(=])(?:\/home|\/Users)\/([A-Za-z0-9._-]+)/g;
      let m;
      while ((m = re.exec(line))) {
        const severity = classifyUserName(m[1]);
        if (!severity) continue;
        hits.push({ sample: trimSample(m[0].trim()), severity });
        break;
      }
      return hits;
    },
  },
  {
    id: 'local-drive-path',
    hint: '本机盘符路径不要入库，改用 <仓库根> / <存档目录> 这类占位',
    skipPath: /^engine\/goose\//,
    scan: (line) => {
      const re = /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]+[^\r\n"'`<>|]{0,140}/g;
      let m;
      const normalized = line.replace(/\\\\/g, '\\');
      while ((m = re.exec(normalized))) {
        const value = m[0].trim().replace(/^[^A-Za-z]+/, '');
        // `X:\Users\<name>` is decided by windows-user-path.
        if (/^[A-Za-z]:[\\/]Users[\\/]/i.test(value)) continue;
        if (!PERSONAL_DRIVE_SEGMENTS.test(value)) continue;
        if (PLACEHOLDER.test(value)) continue;
        return [{ sample: trimSample(value), severity: 'error' }];
      }
      return [];
    },
  },
  {
    id: 'personal-email',
    hint: '个人邮箱不要入库，需要署名时用 GitHub noreply 或 example.com',
    scan: (line) => {
      const re = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
      let m;
      while ((m = re.exec(line))) {
        const domain = m[2].toLowerCase();
        if (EMAIL_DOMAIN_ALLOW.has(domain)) continue;
        if (ASSET_TLD.test(domain)) continue; // openai@3x.png style asset names
        if (m[1].toLowerCase() === 'git' && SCP_HOST_ALLOW.has(domain)) continue; // git@github.com:...
        if (PLACEHOLDER.test(m[0])) continue;
        const personal = [...PERSONAL_EMAIL_PROVIDERS].some(
          (provider) => domain === provider || domain.endsWith(`.${provider}`)
        );
        if (!personal) continue; // fixture domains such as test.com / company.org
        return [{ sample: trimSample(m[0]), severity: 'error' }];
      }
      return [];
    },
  },
];

const SENSITIVE_FILE =
  /(^|\/)(?:\.env(?!\.(?:example|sample|template)$)[^/]*|id_rsa|id_ed25519|.+\.(?:pfx|p12|keystore)|credentials\.json|notify\.json|engine\.local\.toml|\.npmrc|\.netrc)$/i;

function scanFileName(relativePath) {
  const base = path.basename(relativePath);
  if (SENSITIVE_FILE.test(relativePath) || SENSITIVE_FILE.test(base)) {
    return [{ id: 'sensitive-file', sample: base, severity: 'error' }];
  }
  return [];
}

function readStaged(relativePath) {
  return execFileSync('git', ['show', `:${relativePath}`], {
    cwd: REPO_ROOT,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function listStaged() {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

function listTracked() {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

function scanFile(relativePath, buffer) {
  const findings = scanFileName(relativePath).map((hit) => ({ ...hit, file: relativePath, line: 0 }));

  if (buffer.length > MAX_FILE_BYTES) return findings;
  if (buffer.subarray(0, BINARY_PROBE_BYTES).includes(0)) return findings;
  if (SKIP_PATH.test(relativePath)) return findings;

  const lines = buffer.toString('utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length === 0 || line.length > MAX_LINE_CHARS) continue;
    if (/privacy-ignore/.test(line)) continue;
    for (const rule of RULES) {
      if (rule.skipPath && rule.skipPath.test(relativePath)) continue;
      for (const hit of rule.scan(line)) {
        findings.push({ ...hit, id: hit.id || rule.id, file: relativePath, line: index + 1 });
      }
    }
  }
  return findings;
}

function runSelfTest() {
  const cases = [
    ['windows-user-path', 'const p = "C:\\\\Users\\\\Administrator\\\\x";'],
    ['windows-user-path', "'C:/Users/zhangwei/project'"],
    ['local-drive-path', 'cd F:\\\\spiker\\\\hermix-next'],
    ['local-drive-path', 'path = "D:\\\\下载\\\\a.zip"'],
    ['personal-email', 'contact: someone@qq.com'],
    ['webhook-secret', 'https://oapi.dingtalk.com/robot/send?access_token=deadbeefdeadbeefdeadbeef'],
    ['credential-token', 'token = "ghp_abcdefghijklmnopqrstuvwx"'],
    ['url-credentials', ['https://admin', ':', 'pw', '123', '@db.internal.corp/x'].join('')],
  ];
  const allowed = [
    'const p = "C:\\\\Users\\\\dev\\\\x";',
    'cd <仓库根>',
    '`<存档目录>\\\\hermix-desktop`',
    'webhook: https://hooks.slack.com/services/REPLACE/ME',
    'email: someone@example.com',
    'asset: openai@3x.png',
    'remote: git@gitee.com:cena926/crane.git',
    'key: <token>',
    'proxy: http://127.0.0.1:7890',
    'fixture: /home/goose',
  ];
  let failures = 0;
  const detect = (line) => {
    for (const rule of RULES) {
      const hits = rule.scan(line);
      if (hits.length > 0) return { id: rule.id, severity: hits[0].severity };
    }
    return null;
  };
  for (const [expectedId, line] of cases) {
    const hit = detect(line);
    if (!hit || hit.id !== expectedId) {
      failures += 1;
      console.error(`self-test: expected ${expectedId} for: ${line}`);
    }
  }
  for (const line of allowed) {
    const hit = detect(line);
    if (hit) {
      failures += 1;
      console.error(`self-test: unexpected ${hit.id} for: ${line}`);
    }
  }
  if (failures > 0) {
    console.error(`self-test failed: ${failures} case(s)`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `self-test passed (${cases.length + allowed.length} cases; local accounts: ${
      [...LOCAL_USERS].join(', ') || 'none'
    })`
  );
}

function main() {
  const argv = new Set(process.argv.slice(2));
  if (argv.has('--self-test')) {
    runSelfTest();
    return;
  }

  const all = argv.has('--all');
  const strict = argv.has('--strict');
  const warnOnly = argv.has('--warn-only');

  const listed = all ? listTracked() : listStaged();
  const files = listed.filter((file) => path.resolve(REPO_ROOT, file) !== SELF);
  const selfSkipped = listed.length > files.length;
  const findings = [];
  for (const file of files) {
    let buffer;
    try {
      buffer = all ? fs.readFileSync(path.join(REPO_ROOT, file)) : readStaged(file);
    } catch {
      continue;
    }
    findings.push(...scanFile(file.split(path.sep).join('/'), buffer));
  }

  const errors = findings.filter((finding) => finding.severity === 'error');
  const warnings = findings.filter((finding) => finding.severity !== 'error');

  if (findings.length === 0) {
    const scope = `${files.length} 个${all ? '跟踪' : '暂存'}文件${
      selfSkipped ? '，检查脚本自身不参与扫描' : ''
    }`;
    console.log(`隐私检查通过（${scope}）`);
    return;
  }

  const hints = new Map(RULES.map((rule) => [rule.id, rule.hint]));
  hints.set('sensitive-file', '敏感文件不要入库，改用 *.example 模板或本地未跟踪文件');
  const scope = all ? '全量扫描' : '暂存区';
  const stream = warnOnly ? console.warn : console.error;

  stream(`隐私检查${errors.length > 0 || strict ? '未通过' : '有提示'}（${scope}，阻断 ${errors.length} 处 / 提示 ${warnings.length} 处）：`);
  for (const finding of [...errors, ...warnings].slice(0, 60)) {
    const where = finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
    const tag = finding.severity === 'error' ? 'ERROR' : 'WARN ';
    stream(`  ${tag} ${where} [${finding.id}] ${finding.sample}`);
    const hint = hints.get(finding.id);
    if (hint) stream(`        → ${hint}`);
  }
  if (findings.length > 60) stream(`  …还有 ${findings.length - 60} 处`);

  const failing = warnOnly ? false : errors.length > 0 || (strict && warnings.length > 0);
  if (failing) {
    stream('确认不敏感的行可加 privacy-ignore 注释跳过；占位符写法见 AGENTS.md 第 4 节。');
    process.exitCode = 1;
  }
}

main();
