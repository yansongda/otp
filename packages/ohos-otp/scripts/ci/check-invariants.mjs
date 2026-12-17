#!/usr/bin/env node
/**
 * ohos-otp 仓库不变量守卫（零依赖；本地与 CI 共用）。
 *
 * 为什么存在：AGENTS.md §2/§5 的分层不变量此前只靠人自觉维护，被无意破坏时
 * 本地单测**仍然是绿的**（core 内部模块泄漏进 barrel、新增 @kit 导入点、secret 经
 * console 泄漏、测试被删、错误码集合悄悄变化、版本号与 CHANGELOG 脱节），
 * 只有下游消费方或发布之后才会暴露。这里把它们变成可执行的检查。
 *
 * 用法：node scripts/ci/check-invariants.mjs    # 退出码 0 = 全部通过
 *
 * BASELINE 是刻意保留的人工闸门：真要减少测试数量或调整错误码时，必须把改动
 * 写进本文件，使「删测试」成为一个显式、可评审的动作，而不是顺手删掉。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const BASELINE = {
  localTestCases: 301, // library/src/test 的 it( 数量（PC Local Test）
  deviceTestCases: 38, // library/src/ohosTest 的 it( 数量（真实 crypto，需设备）
  errorCodeMembers: 22, // OtpErrorCode 成员数：取值冻结，仅允许显式新增（现含 INVALID_SECRET_CONTAINER / INVALID_MIN_SECRET_BITS / INVALID_CLOCK_OFFSET / INVALID_SECRET_LENGTH）
};

const LIB_SRC = 'library/src/main/ets';
const BARREL = 'library/Index.ets';
const ERROR_FILE = `${LIB_SRC}/OtpError.ets`;
const CORE_ERRORS = `${LIB_SRC}/core/errors.ts`;
const CORE_ALGORITHM = `${LIB_SRC}/core/internal/algorithm.ts`;
const KIT_SOURCE = `${LIB_SRC}/internal/CryptoSource.ets`;

/** 构建产物与依赖目录不参与扫描。 */
const SKIP_DIRS = new Set([
  'node_modules', 'oh_modules', 'build', '.test', '.hvigor', '.preview', '.idea', '.git',
]);

function toPosix(p) {
  return p.split(sep).join('/');
}

function listFiles(absDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(absDir);
  return out;
}

function readText(relPath) {
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

/** 注释行允许提及敏感词（CryptoSource 的文档注释里就有 import 示例）。 */
function isCommentLine(line) {
  return /^\s*(\/\/|\*|\/\*)/.test(line);
}

/** 返回文件里「非注释行」的列表，保持原始行号。 */
function codeLines(relPath) {
  return readText(relPath)
    .split('\n')
    .map((text, i) => ({ no: i + 1, text }))
    .filter((line) => !isCommentLine(line.text));
}

/** 出库源码 = barrel + library/src/main/ets 下全部 .ets。 */
function shippedSources() {
  const files = listFiles(join(REPO_ROOT, LIB_SRC))
    .filter((f) => f.endsWith('.ets'))
    .map((f) => toPosix(relative(REPO_ROOT, f)));
  return [BARREL, ...files];
}

/**
 * 取 JSON5 文本中顶层 `"key": { ... }` 的 body。
 * 不做完整 JSON5 解析：这两个文件只用到「注释 + 对象字面量」，括号配对足够，
 * 且避免为 CI 引入任何依赖。
 */
function objectBody(src, key) {
  const matched = new RegExp(`"${key}"\\s*:\\s*\\{`).exec(src);
  if (!matched) return null;
  const start = src.indexOf('{', matched.index);
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  throw new Error(`${key} 的对象字面量括号未闭合`);
}

/** 对象 body 去掉注释后只剩下空白/逗号，才算「空」。 */
function isEmptyObjectBody(body) {
  const stripped = body.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return !/["'\w]/.test(stripped);
}

function countCases(relDir) {
  let total = 0;
  for (const file of listFiles(join(REPO_ROOT, relDir))) {
    if (!file.endsWith('.ets')) continue;
    total += (readFileSync(file, 'utf8').match(/^[ \t]*it\(/gm) || []).length;
  }
  return total;
}

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check(`@kit 只出现在 ${KIT_SOURCE}`, () => {
  const violations = [];
  for (const rel of shippedSources()) {
    readText(rel)
      .split('\n')
      .forEach((text, i) => {
        if (!text.includes('@kit.') || isCommentLine(text)) return;
        if (rel !== KIT_SOURCE) violations.push(`${rel}:${i + 1}`);
      });
  }
  if (violations.length > 0) {
    throw new Error(`越界出现 ${violations.join(', ')}；新增系统 API 必须落在 ${KIT_SOURCE}`);
  }
  // 反向保护：kit 导入被整体删掉时，上面那条检查会「因为没人引用」而永远通过
  const imports = codeLines(KIT_SOURCE).filter((l) => /from\s+'@kit\./.test(l.text)).length;
  if (imports === 0) throw new Error(`${KIT_SOURCE} 已无 @kit 导入，守卫失去意义`);
  return `1 个导入点 / ${imports} 条 kit import`;
});

check('barrel 不导出 internal/*，且 main 指向 Index.ets', () => {
  const leaked = codeLines(BARREL).filter((l) => /^\s*export\b/.test(l.text) && /internal\//.test(l.text));
  if (leaked.length > 0) {
    throw new Error(`Index.ets:${leaked.map((l) => l.no).join(',')} 导出了 internal/*`);
  }
  const main = /"main"\s*:\s*"([^"]+)"/.exec(readText('library/oh-package.json5'));
  if (!main) throw new Error('library/oh-package.json5 缺少 main 字段');
  if (main[1] !== 'Index.ets') throw new Error(`main 应为 Index.ets，实际为 ${main[1]}`);
  return 'Index.ets 为唯一对外入口';
});

check('运行时依赖保持为空', () => {
  const offenders = [];
  for (const manifest of ['oh-package.json5', 'library/oh-package.json5']) {
    const body = objectBody(readText(manifest), 'dependencies');
    if (body === null) continue; // 没有该字段 = 没有运行时依赖
    if (!isEmptyObjectBody(body)) offenders.push(manifest);
  }
  if (offenders.length > 0) throw new Error(`${offenders.join(', ')} 出现了运行时依赖（本库要求零依赖）`);
  return '根工程与 library 均为 {}';
});

check('库源码零 console / hilog（secret 不外泄）', () => {
  const hits = [];
  for (const rel of shippedSources()) {
    for (const line of codeLines(rel)) {
      if (/\bconsole\s*\.|\bhilog\b|\bHiLog\b/.test(line.text)) hits.push(`${rel}:${line.no}`);
    }
  }
  if (hits.length > 0) throw new Error(`发现日志调用 ${hits.join(', ')}`);
  return '无输出语句';
});

check('未使用 padStart / URLSearchParams（ArkTS 不支持）', () => {
  const hits = [];
  for (const rel of shippedSources()) {
    for (const line of codeLines(rel)) {
      if (/\.padStart\s*\(|new\s+URLSearchParams\b/.test(line.text)) hits.push(`${rel}:${line.no}`);
    }
  }
  if (hits.length > 0) throw new Error(`发现 ArkTS 不可用 API：${hits.join(', ')}`);
  return '仅用 ArkTS 可用 API';
});

check(`测试数量不减少（本地 ≥ ${BASELINE.localTestCases}，设备 ≥ ${BASELINE.deviceTestCases}）`, () => {
  const local = countCases('library/src/test');
  const device = countCases('library/src/ohosTest');
  const problems = [];
  if (local < BASELINE.localTestCases) problems.push(`library/src/test ${local} < ${BASELINE.localTestCases}`);
  if (device < BASELINE.deviceTestCases) problems.push(`library/src/ohosTest ${device} < ${BASELINE.deviceTestCases}`);
  if (problems.length > 0) throw new Error(`${problems.join('；')}（确需减少时请同步修改 BASELINE）`);
  return `本地 ${local} / 设备 ${device}`;
});

check('ohos.yml 的本地单测阈值与 BASELINE 同源', () => {
  // workflow 里 `pass < N` 与本文件 BASELINE.localTestCases 必须相等：两处各写一个数，
  // 守卫要求 301 而 workflow 只卡 240 时，删掉用例仍能全绿（闸门形同虚设）。
  // 正矢锁定整行：避免将来出现第二个 `pass < N`（如设备用例）时抓到错的数字。
  const found = [...readText('../../.github/workflows/ohos.yml').matchAll(/error !== 0 \|\| pass < (\d+)\)/g)];
  if (found.length !== 1) {
    throw new Error(`ohos.yml 应恰有 1 处 \`error !== 0 || pass < N\` 断言，实际 ${found.length} 处`);
  }
  const threshold = Number(found[0][1]);
  if (threshold !== BASELINE.localTestCases) {
    throw new Error(
      `ohos.yml 的 pass < ${threshold} 与 BASELINE.localTestCases = ${BASELINE.localTestCases} 不一致`,
    );
  }
  return `pass < ${threshold} 与 BASELINE 一致`;
});

/** 从 `NAME: "VALUE"` / `NAME = 'VALUE'` 形式的定义块里抽取 name→value。 */
function codePairs(body, pattern) {
  const pairs = new Map();
  for (const line of body.split('\n')) {
    const matched = pattern.exec(line);
    if (matched) pairs.set(matched[1], matched[2]);
  }
  return pairs;
}

check(`OtpErrorCode 恰为 ${BASELINE.errorCodeMembers} 个成员`, () => {
  const matched = /export enum OtpErrorCode\s*\{([\s\S]*?)\n\}/.exec(readText(ERROR_FILE));
  if (!matched) throw new Error('未找到 OtpErrorCode 枚举定义');
  const members = matched[1].split('\n').filter((l) => /^\s*[A-Z0-9_]+\s*=/.test(l)).length;
  if (members !== BASELINE.errorCodeMembers) {
    throw new Error(`实际 ${members} 个；错误码集合冻结，仅允许显式新增并同步调整基线`);
  }
  return `${members} 个错误码`;
});

check('OtpErrorCode 与 core 逐项对拍（名称 + 取值）', () => {
  // 枚举是 ArkTS 侧的强类型投影：名称/取值漂移不会让任何单测变红，只能在这里拦
  const enumBody = /export enum OtpErrorCode\s*\{([\s\S]*?)\n\}/.exec(readText(ERROR_FILE))[1];
  const coreBody = /export const OtpErrorCode = \{([\s\S]*?)\n\} as const;/.exec(readText(CORE_ERRORS))[1];
  const platform = codePairs(enumBody, /^\s*([A-Z0-9_]+)\s*=\s*'([A-Z0-9_]+)'/);
  const core = codePairs(coreBody, /^\s*([A-Z0-9_]+):\s*"([A-Z0-9_]+)",/);

  if (core.size !== platform.size) {
    throw new Error(`core ${core.size} 个 vs 枚举 ${platform.size} 个`);
  }
  const drift = [];
  for (const [name, value] of core) {
    if (!platform.has(name)) drift.push(`枚举缺 ${name}`);
    else if (platform.get(name) !== value) drift.push(`${name}: core=${value} 枚举=${platform.get(name)}`);
  }
  for (const name of platform.keys()) {
    if (!core.has(name)) drift.push(`枚举多出 ${name}`);
  }
  if (drift.length > 0) throw new Error(drift.join('；'));
  return `${core.size} 项完全一致`;
});

check('asOtpErrorCode 覆盖全部错误码', () => {
  // 漏一个 case 会静默兜底到 NOT_IMPLEMENTED，且 ohos 单测只在设备/本地测试里跑
  const body = /export function asOtpErrorCode\(code: string\): OtpErrorCode \{([\s\S]*?)\n\}/.exec(readText(ERROR_FILE))[1];
  const cases = new Set(
    [...body.matchAll(/case '([A-Z0-9_]+)':/g)].map((m) => m[1]),
  );
  const enumBody = /export enum OtpErrorCode\s*\{([\s\S]*?)\n\}/.exec(readText(ERROR_FILE))[1];
  const names = [...codePairs(enumBody, /^\s*([A-Z0-9_]+)\s*=\s*'([A-Z0-9_]+)'/).keys()];
  const missing = names.filter((n) => !cases.has(n));
  if (missing.length > 0) throw new Error(`缺少 case：${missing.join(', ')}`);
  return `${cases.size} 个 case`;
});

check('CryptoSource 算法映射与 core 算法事实表逐项对拍', () => {
  // toMacAlgName 是平台手写映射（.ets 不能由 sync-core 生成）：core 加了算法而这里没跟上，
  // 只会表现为运行期 INVALID_ALGORITHM；default 一旦改成 return 'SHA1' 更是静默降级。
  const coreAlgs = new Set(
    [...readText(CORE_ALGORITHM).matchAll(/case ["']([A-Z0-9]+)["']:\s*return/g)].map((m) => m[1]),
  );
  const fn = /function toMacAlgName\(algorithm: string\): string \{([\s\S]*?)\n\}/.exec(readText(KIT_SOURCE));
  if (fn === null) throw new Error('未找到 toMacAlgName 定义');
  const body = fn[1];
  const platformAlgs = new Set([...body.matchAll(/case '([A-Z0-9]+)':/g)].map((m) => m[1]));

  const missing = [...coreAlgs].filter((a) => !platformAlgs.has(a));
  const extra = [...platformAlgs].filter((a) => !coreAlgs.has(a));
  if (missing.length > 0) throw new Error(`平台映射缺少算法：${missing.join(', ')}`);
  if (extra.length > 0) throw new Error(`平台映射多出 core 没有的算法：${extra.join(', ')}`);
  if (!/default:[\s\S]*?otpFail\('INVALID_ALGORITHM'\)/.test(body)) {
    throw new Error("toMacAlgName 的 default 分支必须抛 INVALID_ALGORITHM（不得静默降级 SHA1）");
  }
  return `${coreAlgs.size} 个算法完全一致，未知算法 fail-closed`;
});

check('OtpError 设置 name = \'OtpError\'', () => {
  // provider 错误契约靠 name 判定（core engine 只兜未知错误）；不得删除
  if (!/this\.name\s*=\s*'OtpError'/.test(readText(ERROR_FILE))) {
    throw new Error("OtpError.ets 未设置 this.name = 'OtpError'");
  }
  return 'provider 错误契约的 name 已固定';
});

check('core 副本 OtpError 设置 name = \'OtpError\'', () => {
  // 生成副本同样靠 name 参与 engine 的错误判别；与本文件口径必须一致（生成副本禁止手改）
  if (!/this\.name\s*=\s*["']OtpError["']/.test(readText(CORE_ERRORS))) {
    throw new Error("core/errors.ts 未设置 this.name = 'OtpError'");
  }
  return 'core 副本 name 契约一致';
});

check('core 副本头摘要与正文一致', () => {
  // 副本头是 `core-sha256:<12hex>` = 正文 SHA-256 前 12 位（不是 git commit：squash 合并后
  // commit 会变成不可达对象，见 scripts/sync-core.mjs）。这里独立重算一遍：手改正文或头都会被发现，
  // 且不依赖 sync-core 实现（与 sync:core:check 互为交叉验证）。
  const bad = [];
  for (const file of listFiles(join(REPO_ROOT, `${LIB_SRC}/core`))) {
    if (!file.endsWith('.ts')) continue;
    const rel = toPosix(relative(REPO_ROOT, file));
    const text = readFileSync(file, 'utf8');
    const cut = text.indexOf('\n');
    if (cut < 0) {
      bad.push(`${rel}（无生成头）`);
      continue;
    }
    const matched = /\(core-sha256:([0-9a-f]{12})\)/.exec(text.slice(0, cut));
    if (!matched) {
      bad.push(`${rel}（头缺 core-sha256）`);
      continue;
    }
    const body = createHash('sha256').update(text.slice(cut + 1)).digest('hex').slice(0, 12);
    if (body !== matched[1]) bad.push(`${rel}（摘要 ${matched[1]} 与正文 ${body} 不符）`);
  }
  if (bad.length > 0) {
    throw new Error(`${bad.join('、')}；请运行 bun run sync:core 重新生成（副本禁止手改）`);
  }
  return '全部副本头摘要与正文一致';
});

check('版本号与 CHANGELOG 一致', () => {
  const version = /"version"\s*:\s*"([^"]+)"/.exec(readText('library/oh-package.json5'))?.[1];
  if (!version) throw new Error('library/oh-package.json5 缺少 version');
  // 只匹配版本号标题：`## [Unreleased]` 等非版本段必须跳过（发布前写入的破坏性变更清单）
  const heading = /^##\s+\[?([0-9]+\.[0-9]+\.[0-9]+)\]?/m.exec(readText('library/CHANGELOG.md'))?.[1];
  if (!heading) throw new Error('library/CHANGELOG.md 缺少版本标题');
  if (heading !== version) throw new Error(`oh-package.json5 为 ${version}，CHANGELOG 最新标题为 ${heading}`);
  return `v${version}`;
});

check('README 保留安装命令', () => {
  for (const readme of ['library/README.md', 'library/README-cn.md']) {
    if (!readText(readme).includes('ohpm install @yansongda/otp')) {
      throw new Error(`${readme} 缺少 'ohpm install @yansongda/otp'`);
    }
  }
  return 'README / README-cn 均已声明安装方式';
});

check('library/example/README.md 存在（OHPM「支持文档 / example」评分项）', () => {
  // hvigor 对 bytecode HAR 的 release 白名单目录名正是 example，删除即丢 20 分且无任何本地报错。
  const rel = 'library/example/README.md';
  let stat;
  try {
    stat = statSync(join(REPO_ROOT, rel));
  } catch {
    throw new Error(`缺少 ${rel}（该目录会随 HAR 发布，勿删）`);
  }
  if (!stat.isFile() || stat.size === 0) throw new Error(`${rel} 为空或不是文件`);
  return `${rel}（${stat.size} 字节）`;
});

check('HAR 不带会与下游撞名的模板示例资源', () => {
  // `page_show` / `page_text_font_size` 是 DevEco 新建 Static Library 的模板残留，库内零引用；
  // 下游会与 @ohos/axios（page_show）或宿主模板 float（page_text_font_size）撞名，
  // 每次构建刷 `Warning: '...' conflict`。出现即说明模板资源被恢复/新增。
  const banned = ['page_show', 'page_text_font_size'];
  const resDir = join(REPO_ROOT, 'library/src/main/resources');
  const hits = [];
  if (existsSync(resDir)) {
    for (const file of listFiles(resDir)) {
      const text = readFileSync(file, 'utf8');
      for (const name of banned) {
        if (new RegExp(`"name"\\s*:\\s*"${name}"`).test(text)) {
          hits.push(`${toPosix(relative(REPO_ROOT, file))}:${name}`);
        }
      }
    }
  }
  if (hits.length > 0) throw new Error(`发现会与下游撞名的模板资源：${hits.join(', ')}`);
  return `resources 下无 ${banned.join(' / ')}`;
});

check('release 字节码 HAR 不打包 sourceMap（packSourceMap 未开启）', () => {
  // 华为官方默认：packSourceMap 不配置时 debug=true / release=false；
  // release 打包 sourceMap 会泄露代码资产，且下游 sourceMapsPath 告警属非阻断 WARN（README 已声明可忽略）。
  const profile = readText('library/build-profile.json5');
  if (/["']?packSourceMap["']?\s*:\s*true/.test(profile)) {
    throw new Error('library/build-profile.json5 开启了 packSourceMap；本库按官方默认 release 不带 sourceMap');
  }
  return 'packSourceMap 未开启';
});

console.log(`\n仓库不变量检查：${toPosix(REPO_ROOT)}\n`);
let failed = 0;
for (const c of checks) {
  try {
    const detail = c.fn();
    console.log(`  ✓ ${c.name}${detail ? `  —  ${detail}` : ''}`);
  } catch (error) {
    failed++;
    console.log(`  ✗ ${c.name}  —  ${error.message}`);
  }
}
console.log(`\n${checks.length - failed}/${checks.length} 通过${failed ? `，${failed} 项失败` : ''}\n`);
process.exit(failed ? 1 : 0);
