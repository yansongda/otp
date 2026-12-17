# AGENTS.md —— ohos-otp 工程上下文

> 面向所有在该包工作的 coding agent / 协作者。**动手前先读本文件**；当前实现以 `packages/core` 源码为准，全仓现行设计文档见仓库根 `docs/otp-lib-design.md`（与源码冲突时以源码为准）。

## 1. 项目定位

- 本目录是 monorepo 的 `packages/ohos-otp`；`library/` = HAR 库 **`@yansongda/otp`**：RFC 4226 HOTP + RFC 6238 TOTP（SHA1/SHA256/SHA512，6/7/8 位，otpauth URI，漂移窗口，时钟偏移校准，可选严格 base32 解析）。零运行时依赖。
- **实现全部来自 `packages/core`（唯一源码）**，经 `bun run sync:core` 生成为 `library/src/main/ets/core/**`；本包只保留薄壳、平台类型层与 crypto 实现。
- `entry/` = 消费方 smoke demo（仅依赖 barrel，**不参与** HAR 打包）。
- 兼容性：`compatibleSdkVersion 6.0.0(20)`（API 12–19 工程无法消费，README 已声明）。
- 现状：本地单测全绿；设备端 `ohosTest` 全绿；RFC 向量 10/10 + 18/18；`ohpm prepublish` 通过。已发布至 OHPM（当前版本以 `library/oh-package.json5` 为准）。用例条数不写死在文档里（易腐坏），以命令输出与守卫的 BASELINE 为准。覆盖率门槛以 `.github/workflows/ohos.yml` 的 `COVERAGE_MAX_UNCOVERED`（未覆盖行数上限）为准。

## 2. 分层与不变量（**改动必须遵守**）

| 层              | 位置                                                                                                                 | 约束                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 共享实现        | `library/src/main/ets/core/**`（**sync-core 生成，禁止手改**）                                                       | 现代 TS；跨边界签名只用基础类型               |
| 薄壳            | `{HOTP,TOTP,Secret,OTPAuthURI}.ets`、`internal/{Base32,Counter,Digits,TimeStep,Truncate,OtpEngine,HmacProvider}.ets` | 只做 re-export；OTPAuthURI 额外做一次类型投影 |
| 平台类型层      | `OtpOptions.ets`（enum + extends core DTO）、`OtpError.ets`（enum + 错误码映射）                                     | 保留 ArkTS 严格类型                           |
| kit-only 实现层 | `internal/CryptoSource.ets`                                                                                          | `@kit.CryptoArchitectureKit` + `core/crypto`  |
| 出口            | `Index.ets`                                                                                                          | 注册 crypto + 注册错误工厂 + 公开符号         |

1. **`internal/CryptoSource.ets` 是全库唯一 `@kit` 导入点**：新增任何系统 API 调用都必须落在该文件；验证 `grep -rn "@kit\." library/src/main/ets/ library/Index.ets` 只应命中它。
2. **core 副本与外层薄壳必须 kit-free**：ArkTS 的 `import` 静态且传递，薄壳一旦间接引入 kit，本地单测会在**模块加载期**整体失败。
3. **core 副本禁止手改**：改动只能改 `packages/core`（唯一源码），再跑 `bun run sync:core`；CI 用 `sync:core:check` 拦漂移。
   副本头是 `// AUTO-GENERATED from packages/core/src/<rel> (core-sha256:<12hex>)`，摘要 = 该文件**正文**的 SHA-256 前 12 位
   （刻意**不写** git commit：squash 合并会让分支 commit 变成不可达对象）。**溯源三步**：
   ① `git log -S 'core-sha256:<12hex>' -- packages/ohos-otp/library/src/main/ets/core` 找到引入该摘要的提交；
   ② `git show <commit>:packages/core/src/<rel> | shasum -a 256 | cut -c1-12` 复核摘要；
   ③ 该提交 tree 里的 `packages/core/src/<rel>` 就是生成副本用的源码。
4. **`pure-js/` 与 core 的 `index.ts` 不同步**：hvigor 会编译模块内**全部** `.ts`（未 import 的也会进 abc），所以 `scripts/sync-core.mjs` 排除 `pure-js`、`pure-js.ts` 与 core 的 barrel `index.ts`（副本里没人 import 它，但深导入会拿到未注册 provider / 错误工厂的 core）；ohos 不得 import 这两个入口。
5. **core 不进 barrel**：`Index.ets` 只导出 `OtpError`/`OtpErrorCode`/DTO/`Secret`/`HOTP`/`TOTP`/`OTPAuthURI`；测试经薄壳深路径 import。
6. **取模只在 `Digits.format` 发生一次**；`Truncate` 只截断（`& 0x7f`，31 位非负）。
7. **secret 绝不外泄**：库内零 `console.*`/`hilog`；`OtpError` 消息为固定文案；`Secret` 刻意不实现 `toString()`，脱敏靠 `toJSON()` → `'[REDACTED]'`。
8. **`verify` 恒定时间**：窗口内**扫完所有候选**（每个候选都算、都比）后才返回结果；多重命中时取 **|delta| 最小**（同距离取**正方向**，永不把 counter 往回退），禁止加早退优化。tie-break / 早退证据由 core 单测覆盖（`engine.test.ts`），本包不重复造 stub provider；副本行为由 `sync:core:check` 对拍，所以 `.ets` 用例只留单命中场景。
9. **`library/example/` 随 HAR 发布，不得删除/改名**：hvigor 对 bytecode HAR 的 release 白名单目录名就是 `example`（`RELEASE_HAR_WHITE_LIST_DIR_NAME`），该目录会被原样打进包内 `package/example/`；OHPM「支持文档 / example」的 20 分完全依赖它。里面只放文档（README），不放不参与编译与 lint 的源码。缺失由 `scripts/ci/check-invariants.mjs` 与 CI 的 HAR 内容校验拦截。
10. **provider 错误契约**：`CryptoSource` 失败必须经 core 的 `otpFail` 走平台工厂（`name === 'OtpError'`），engine 只把**未知**错误收敛为 `CRYPTO_FAILED`；未知算法必须 `INVALID_ALGORITHM`（绝不静默降级 SHA1），算法集合由守卫与 core `internal/algorithm.ts` 逐项对拍。
11. **HAR 产物纯净**：`library/src/main/resources/` 不保留 DevEco 模板示例资源（`page_show` 与 `@ohos/axios` 撞名、`page_text_font_size` 与宿主模板撞名，下游每次构建会刷 `Warning: '...' conflict`；已确认库内零引用）。release 构建**不配置** `arkOptions.packSourceMap`（官方默认 release=false，开启会泄露代码资产）；下游 `ArkTS:WARN Property 'sourceMapsPath' not found` 非阻断、README 已声明可忽略，本库堆栈由发布方用归档的 `mapping/sourceMaps.map` 二次解析。守卫与 `ohos.yml` 的 HAR 内容校验双处兜底。

其他冻结契约：`OtpOptions` 字段名/可选性冻结（v1 起仅允许**新增可选字段**）；`OtpErrorCode` 的 v1 17 个取值冻结（现共 22 个，新增码必须与 core 码表、守卫基线与四份 README 同步）；全同步 API（`*Sync` 链路）；零运行时依赖。

## 3. 命令（实测可跑）

```bash
# 先设环境：hvigor 需要 DEVECO_SDK_HOME 与可用的 node（≥ 20；本机 v26，CI 用工具链自带 node）
export PATH="$(command -v node >/dev/null && dirname "$(command -v node)"):$PATH"
DEVECO_SDK_HOME="/Applications/DevEco-Studio.app/Contents/sdk"   # 必须指向 Contents/sdk（父层），不是 sdk/default
HB=/Applications/DevEco-Studio.app/Contents/tools/hvigor/bin/hvigorw
OHPM=/Applications/DevEco-Studio.app/Contents/tools/ohpm/bin/ohpm
HDC=/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc
# 仓库根无 hvigorw；-c modelVersion=6.1.1 为兜底（须与 oh-package.json5 / hvigor/hvigor-config.json5 一致）

# 本地单测 + 覆盖率（PC；改算法逻辑后必跑）
$HB --no-daemon -c modelVersion=6.1.1 test --mode module -p module=library@default -p testType=local -p coverage=true
#   → Tests run: <N>, Pass: <N>（条数由 library/src/test 的 it( 决定，不写死；覆盖率门槛见 CI 的 COVERAGE_MAX_UNCOVERED）

# 库产物（release）
$HB --no-daemon -c modelVersion=6.1.1 assembleHar --mode module -p module=library@default -p product=default -p buildMode=release
#   → library/build/default/outputs/default/library.har

# 消费方 HAP（验证 barrel 可被 entry 消费）
$HB --no-daemon -c modelVersion=6.1.1 assembleHap --mode module -p module=entry@default -p product=default

# 发布预检（必做；不执行 publish）
$OHPM prepublish library/build/default/outputs/default/library.har

# 设备端真实 crypto 用例（需模拟器/真机；ohosTest 的 hvigor 包装命令需 signingConfigs 非空）
$HB --no-daemon -c modelVersion=6.1.1 onDeviceTest --mode module -p module=library@default -p testType=ohosTest
#  备选：DevEco Studio → 右键 library/src/ohosTest → Run；或 hdc install 后
#  $HDC shell "aa test -b cn.yansongda.otp -m library_test -s unittest OpenHarmonyTestRunner -s timeout 120000"

# 零 SDK 依赖的两条（CI 的 guard.yml / ci.yml 跑的就是它们，可先跑）
bash scripts/ci/lint-local.sh          # CodeLinter；exit 4 = 命中 error，0 = 通过（不带 -e 永远 0）
node scripts/ci/check-invariants.mjs   # 仓库不变量守卫（含版本一致性 / 错误码对拍 / 测试条数下限等）
```

**CI（GitHub Actions，workflow 均在仓库根 `.github/workflows/`）**：`guard.yml` = 不变量守卫（ubuntu-latest，无 SDK，秒级）；`ohos.yml` = CodeLinter + PC 单测（覆盖率门槛 = 未覆盖行数上限，见 `COVERAGE_MAX_UNCOVERED`）+ `assembleHar` + `ohpm prepublish` + entry HAP smoke，产物含 `library.har` 与覆盖率报告。工具链取自社区镜像的华为 command-line-tools（`CLI_VERSION` 与归档 sha256 钉在 workflow 里，升级走显式 PR）；**跑在 `macos-15`，因为 local test 要起 Previewer（见 §8）**。本地无 SDK 时用上面两条脚本 + `bash scripts/ci/lint-local.sh` 复现 lint 与守卫。**CI 不执行 `ohpm publish` / `git push`**（§7 人工闸门）。

**覆盖率门槛（`COVERAGE_MAX_UNCOVERED`，未覆盖行数上限）**：只允许下调；上调必须在 PR 里写明理由。为什么不用百分比：删掉冗余代码会让分母变小、百分比下降（正向改动被误判），代码膨胀时又会偷放水；未覆盖行数只在「真的少测了」时上升，与门槛意图一致（百分比仍打印进日志与 step summary）。

**hvigor 并发**：同一时刻只跑一个 hvigor 任务（工程级锁），并行 agent 需串行放行。

## 4. 测试策略（**禁止用 mock 冒充真实验证**）

| 目录            | 环境                           | 覆盖                                                                             |
| --------------- | ------------------------------ | -------------------------------------------------------------------------------- |
| `src/test/`     | PC Local Test（kit-free 可跑） | 纯算法核心全链路 + 公开类（注入 `HmacFixture`/`RandomFixture`）+ RFC 黄金向量    |
| `src/ohosTest/` | 设备/模拟器                    | 真实 `CryptoFrameworkHmac`、barrel 注册链路、默认 provider（**不注入 fixture**） |

- 新算法逻辑只改 `packages/core` 并补 core 测试；`src/test` 的用例（条数以守卫 BASELINE 为准）经薄壳直接测 core（断言不变），涉及真实 crypto 的断言只能放 `src/ohosTest`。
- 向量唯一来源：`src/test/vectors/RfcVectors.ets`——**逐字照抄，禁止自行推导或补算**；期望值不得由被测实现反推（自证）。
- Local Test 环境下 cryptoFramework 返回空数据（`doFinalSync()` 的 DataBlob `len=0`），是环境限制而非缺陷；不要在 PC 用例里断言真实 digest。
- 测试文件禁止 `expect(true)` 占位；`it(` 计数不得下降。

## 5. 代码约定

- 缩进 2 空格、单引号、无 Tab；注释用中文，只写「为什么 / 约束 / RFC 依据 / ArkTS 陷阱」，不逐行复述代码。
- 不引入运行时依赖（含测试期第三方算法库）；`dependencies` 必须保持 `{}`。
- core 内部错误一律 `otpFail(code)`（由平台工厂注入公开错误类）；平台层（`OtpError` / `CryptoSource`）用 `throw new OtpError(code, FIXED_MESSAGE)`。不得新增错误码，也不得改已有码的字符串值。
- ArkTS 注意：位运算是 32 位有符号（大整数须 high/low 拆分）；不用 `padStart`；不假设 `URLSearchParams` 可用；`JSON.stringify` 会调用 `toJSON()`。
- lint：`code-linter.json5` 里 `@security/no-unsafe-mac` 保留 warn 是**有意的策略保留**（RFC 6238 §1.2 互操作依据）；不放宽规则、不加 disable 注释。注意 2026-10-02 实测：全库扫描 0 缺陷——算法名经参数传入而非字面量，该规则当前不触发；CI 用 `-e error`，因此不会被它卡住。

## 6. 文档职责

| 路径                                                       | 用途                                                                              | 是否入库                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------- |
| 仓库根 `docs/otp-lib-design.md`                            | 全仓现行设计文档（分层/契约/URI 规则/错误模型/向量/发布）；本包细节仍以本文件为准 | ✅                        |
| `docs/implementation/`、`docs/evidence/`、`docs/learning/` | 执行计划、验证证据、共享知识（过程产物）                                          | ❌ 已 gitignore，本地保留 |
| `library/README.md`（英文，必交）/ `README-cn.md`          | 使用说明、错误码故障排查表、覆盖边界声明                                          | ✅                        |
| `library/CHANGELOG.md`                                     | **必须含当前版本号**                                                              | ✅                        |

## 7. 发布流程（人工闸门）

1. 改 `library/oh-package.json5` 的 `version`（semver；**同版本发布后不可覆盖**）。
2. 更新 `library/CHANGELOG.md`（含新版本号）；README 保持含 `ohpm install @yansongda/otp`。
3. 跑单测 + `assembleHar` + `ohpm prepublish`；确认 HAR 内 `src/test`/`ohosTest` 计数为 0。
4. **`ohpm publish` / `git push` / 创建 remote 一律需人工授权**，agent 不得自行执行。

## 8. 已知环境坑

- 未设 `DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk` 会报 `00303217 Configuration Error`；指向 `sdk/default` 或更深层会报 `00303312 Cannot find the corresponding SDK version`。
- 仓库根无 `hvigorw`，用 DevEco 绝对路径；`hvigor` 与 `oh-package.json5` 的 `modelVersion` 必须一致（当前均 6.1.1）。
- 构建会写 `hvigor/` 缓存、`local.properties` 与模块根 `BuildProfile.ets`（均已 gitignore）；不要把构建产物提交进来。
- HAR 模块的 ohosTest 打包可能报 `--resources-path is invalid`（工程级限制）；设备用例优先走 DevEco IDE。
- `hdc` 不在 PATH，用上面的绝对路径。
- CodeLinter 两种入口：华为 command-line-tools 的 `codelinter`，或 DevEco 内置引擎 `<DevEco>/Contents/plugins/codelinter/run/index.js`（`scripts/ci/lint-local.sh` 会自动二选一）。三个坑：**不带 `-e` 时无论多少缺陷都返回 0**；lint 路径必须在工程目录内；工程根必须有 `hvigorfile.ts`，否则报 `The entered inspection path is incorrect`。
- **`hvigorw test -p testType=local` 会启动 SDK 里的 Previewer（ArkUI 图形进程）来跑用例**，实测命令行：`<SDK>/default/openharmony/previewer/common/bin/Previewer -d -abp .test/testability/TestAbility.abc -ilt true ... -device phone -shape rect -or 1080 2340`。所以：没有图形栈的环境（如 Linux 托管 runner）会静默挂住直到超时（2026-10-02 run 37025896902 就是这样卡到 60 分钟被 kill）；本地无 GUI 的 Linux 机器同样跑不了。CI 因此跑在 `macos-15`。
