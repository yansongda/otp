# @yansongda/otp

面向 ArkTS（HarmonyOS）的 RFC 4226（HOTP）与 RFC 6238（TOTP）一次性密码库。

协议实现来自本 monorepo 的共享 core（`packages/core`）；本包只补 ArkTS 类型层与 `@kit.CryptoArchitectureKit` crypto provider，行为与微信小程序包一致。

> **兼容性**：需要 `compatibleSdkVersion >= 6.0.0(20)`。

## 特性

- RFC 4226 HOTP 与 RFC 6238 TOTP
- SHA1 / SHA256 / SHA512（`OtpAlgorithm`，RFC 6238 §1.2）
- 6 / 7 / 8 位验证码（RFC 4226 §5.3）
- 漂移窗口校验（`HotpVerifyOptions` / `TotpVerifyOptions`）与时钟偏移校准（`syncClockOffset`）
- `Secret` 规范化、校验、随机生成与 `toJSON()` 序列化脱敏
- `otpauth://` URI 解析与生成（`OTPAuthURI`）
- 统一错误模型：`OtpError` + `OtpErrorCode`
- 全同步 API，零运行时依赖（仅系统 `@kit.CryptoArchitectureKit`）

## 安装

```bash
ohpm install @yansongda/otp
```

## 快速开始

```ets
import { TOTP, HOTP, Secret, OTPAuthURI, OtpError } from '@yansongda/otp';

// ---- TOTP：默认 SHA1 / 6 位 / 30 秒周期 ----
const totp = new TOTP({
  secret: 'JBSWY3DPEHPK3PXP',
  issuer: 'ACME', // 可选
  account: 'alice@example.com' // toURI() 必填（label 的唯一来源）
});

const code: string = totp.generate();        // 当前 6 位验证码
const remaining: number = totp.remaining();  // 本窗口剩余整秒（1..30）
const progress: number = totp.progress();    // 本窗口进度（0..1）

// 带 1 步漂移窗口校验：返回漂移 delta，未命中返回 null
const delta: number | null = totp.verify(code, { window: 1 });
if (delta !== null) {
  totp.syncClockOffset(delta);               // 向码源时钟对齐（RFC 6238 §6）
}

// 序列化为 / 从 otpauth:// URI 恢复
const uri: string = totp.toURI(); // 需要 account，否则抛 INVALID_OTPAUTH_URI
const restored: TOTP = TOTP.fromURI(uri);

// ---- HOTP：基于计数器（RFC 4226）----
const hotp = new HOTP({ secret: 'JBSWY3DPEHPK3PXP', counter: 0 });
const hotpCode: string = hotp.generate();
const hotpDelta: number | null = hotp.verify(hotpCode, { window: 5 });
// 命中后应持久化下一个 counter（RFC 4226 §7.4 防重放）：counter = base + delta + 1
// （本库不会替你推进实例 counter）

// ---- Secret 工具 ----
const secret = Secret.fromBase32('JBSWY3DPEHPK3PXP');
// 可选严格模式：拒绝非规范 base32 尾长/尾位（抛 INVALID_BASE32_PADDING）
const strictSecret = Secret.fromBase32('JBSWY3DPEHPK3PXP', { strict: true });
const randomSecret = Secret.generate();      // 20 字节 = 160 bit（RFC 4226 §4 R6 推荐）
const b32: string = secret.toBase32();       // 规范化大写、无填充
const bits: number = secret.bitLength;       // 该 10 字节密钥为 80

// ---- 错误处理：一切失败均抛 OtpError ----
try {
  new TOTP({ secret: 'JBSWY3DPEHPK3PXP', digits: 5 }); // digits 非法
} catch (e) {
  if (e instanceof OtpError) {
    const code = e.code;                     // 例如 'INVALID_DIGITS'（OtpErrorCode 之一）
  }
}
```

## API

### 选项

| 类型                | 字段                                                                             | 默认值                    |
| ------------------- | -------------------------------------------------------------------------------- | ------------------------- |
| `HmacOptions`       | `secret: string`（必填，base32 宽松解析）                                        | —                         |
|                     | `algorithm?: OtpAlgorithm`                                                       | `SHA1`                    |
|                     | `digits?: number`（仅 6 / 7 / 8）                                                | `6`                       |
|                     | `minSecretBits?: number`                                                         | `0`（不强制）             |
| `TotpOptions`       | `period?: number`（秒）                                                          | `30`                      |
|                     | `t0?: number`（秒）                                                              | `0`                       |
|                     | `clockOffsetMs?: number`                                                         | `0`                       |
|                     | `issuer?` / `account?: string`（构造期可选；`toURI()` 必填）                     | 空                        |
| `HotpOptions`       | `counter?: number`                                                               | `0`                       |
|                     | `issuer?` / `account?: string`（构造期可选；`toURI()` 必填）                     | 空                        |
| `VerifyOptions`     | `HotpVerifyOptions` / `TotpVerifyOptions` 的超集（同时接受两者），优先用按类选项 | —                         |
| `HotpVerifyOptions` | `counter?: number`、`window?: number`（[0, 10] 步）                              | `window: 0`               |
| `TotpVerifyOptions` | `timestamp?: number`（epoch ms 安全整数）、`window?: number`（[0, 10] 步）       | `Date.now()`、`window: 0` |
| `MAX_VERIFY_WINDOW` | 漂移窗口上限（步，双向）                                                         | `10`                      |

### 类与方法

| API                                                                                         | 说明                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new TOTP(options: TotpOptions)`                                                            | 构造 TOTP；选项在构造期同步校验，非法即抛 `OtpError`                                                                                                                                                                                                                                                        |
| `totp.generate(timestampMs?: number): string`                                               | 生成当前（或指定时刻）验证码；`digits` 位零填充字符串                                                                                                                                                                                                                                                       |
| `totp.verify(token: string, options?: TotpVerifyOptions): number \| null`                   | 恒定时间比对；返回漂移 delta（`0`=当前步，`-1`=上一步），未命中返回 `null`；多个候选同时命中时取最接近当前步的（同距离取正方向）                                                                                                                                                                            |
| `totp.remaining(timestampMs?: number): number`                                              | 当前窗口剩余整秒，取值 `[1, period]`                                                                                                                                                                                                                                                                        |
| `totp.progress(timestampMs?: number): number`                                               | 当前窗口进度，取值 `[0, 1)`                                                                                                                                                                                                                                                                                 |
| `totp.syncClockOffset(delta: number): void`                                                 | 向码源时钟对齐：`clockOffsetMs += delta * period * 1000`（delta = 码源 counter − 本地 counter；须为安全整数，可为负）                                                                                                                                                                                       |
| `totp.clockOffsetMs: number`                                                                | 当前时钟偏移（毫秒）                                                                                                                                                                                                                                                                                        |
| `totp.toURI(): string` / `TOTP.fromURI(uri: string): TOTP`                                  | 序列化为 / 从 `otpauth://totp/...` URI 恢复                                                                                                                                                                                                                                                                 |
| `new HOTP(options: HotpOptions)`                                                            | 构造 HOTP                                                                                                                                                                                                                                                                                                   |
| `hotp.generate(counter?: number): string`                                                   | 生成验证码（缺省用构造值）                                                                                                                                                                                                                                                                                  |
| `hotp.verify(token: string, options?: HotpVerifyOptions): number \| null`                   | 恒定时间比对；返回 counter 偏移或 `null`（多个候选同时命中时取最接近基准的，同距离取正方向）                                                                                                                                                                                                                |
| `hotp.toURI(): string` / `HOTP.fromURI(uri: string): HOTP`                                  | 序列化为 / 从 `otpauth://hotp/...` URI 恢复                                                                                                                                                                                                                                                                 |
| `Secret.fromBase32(s: string, options?: ParseOptions): Secret`                              | 从 base32 字符串构造（默认宽松：大小写/空白/填充；`{ strict: true }` 额外要求规范尾部；入参非字符串抛 `INVALID_SECRET_CONTAINER`）                                                                                                                                                                          |
| `Secret.fromBytes(bytes: Uint8Array \| Uint8ClampedArray \| ArrayBuffer): Secret`           | 从字节容器构造（8 位无符号视图 + `ArrayBuffer`，拷贝语义；空数据抛 `EMPTY_SECRET`，其他类型抛 `INVALID_SECRET_CONTAINER`）                                                                                                                                                                                  |
| `Secret.generate(bytes: number = 20): Secret`                                               | 经注册的随机源生成随机 secret                                                                                                                                                                                                                                                                               |
| `secret.toBase32(): string`                                                                 | 规范化大写、无填充 base32                                                                                                                                                                                                                                                                                   |
| `secret.bytes` / `secret.byteLength` / `secret.bitLength`                                   | 强度自省（bytes 为拷贝）                                                                                                                                                                                                                                                                                    |
| `secret.toJSON(): string`                                                                   | 序列化脱敏——`JSON.stringify` 时返回 `'[REDACTED]'`                                                                                                                                                                                                                                                          |
| `OTPAuthURI.parse(uri: string, options?: ParseOptions): OtpAuthParams`                      | 解析 `otpauth://` URI（未知 query 参数与 type 不适用的参数（TOTP 的 `counter`、HOTP 的 `period`）忽略；`{ strict: true }` 校验 secret 尾部；label 按 ABNF 切分：分隔符为 `:` 或 `%3A`，其后空格是 padding）。label 非法（`account` 缺失 / 为空 / 含冒号、段不可编码）或已知参数重复 → `INVALID_OTPAUTH_URI` |
| `OTPAuthURI.build(params: OtpAuthParams): string`                                           | 生成规范 `otpauth://`；label 仅由 `account` 派生（`account` 必填且不得含冒号，违者抛 `INVALID_OTPAUTH_URI`）。`issuer` 含冒号或 `account` 以空格开头时省略 label 前缀（只写 `issuer=`）                                                                                                                     |
| `interface ParseOptions { strict?: boolean }`                                               | `Secret.fromBase32` / `OTPAuthURI.parse` 共用的解析选项；缺省为宽松                                                                                                                                                                                                                                         |
| `enum OtpAlgorithm { SHA1, SHA256, SHA512 }`                                                | 算法枚举（字符串值）                                                                                                                                                                                                                                                                                        |
| `enum OtpType { TOTP = 'totp', HOTP = 'hotp' }`                                             | URI 类型枚举（字符串值）                                                                                                                                                                                                                                                                                    |
| `class OtpError extends Error { readonly code: OtpErrorCode; readonly codeString: string }` | 统一错误模型（`name` 固定 `OtpError`）；按 `code` 分支，未知码用 `codeString`                                                                                                                                                                                                                               |

### 严格 base32 解析

`{ strict: true }`（`Secret.fromBase32` 与 `OTPAuthURI.parse` 共用）只拒绝「规范 base32 不可能产生」的文本；判定发生在库内**归一化之后**，因此大小写、空白、尾部 `=` 仍被容忍：

| 输入（归一化后）                                    | `len % 8` | 默认                  | `{ strict: true }`                |
| --------------------------------------------------- | --------- | --------------------- | --------------------------------- |
| `JBSWY3DPEHPK3PXP`（16 字符）                       | 0         | OK                    | OK                                |
| `MY` / `MZXQ` / `MZXW6` / `MZXW6YQ`（RFC 4648 §10） | 2/4/5/7   | OK                    | OK                                |
| `MB` / `MZXR` / `MZXW7` / `MZXW6YT`（填充位非 0）   | 2/4/5/7   | 静默重编码（`MA` …）  | `INVALID_BASE32_PADDING`          |
| `A`（尾长 1，解码后 0 字节）                        | 1         | `SECRET_TOO_SHORT`    | `SECRET_TOO_SHORT`（同码）        |
| `AAA` / `MZXW6Y`（尾长 3 / 6，结构性非法）          | 3/6       | OK                    | `INVALID_BASE32_PADDING`          |
| `AB1`（非法字符）                                   | 3         | `INVALID_BASE32_CHAR` | `INVALID_BASE32_CHAR`（优先校验） |

适合用在「账户导入」等边界：拒绝被截断或手工改写的 secret，而不是静默规范化。该判据等价于 `encode(decode(normalized)) === normalized`（decode 对缺位补 0）。

## otpauth label 语义

label 是 account 的唯一来源。规范文本是 Google 的 Key URI Format（IANA 只把 `otpauth` 注册为
provisional，CRI #13829，**不是 RFC**）：
`label = accountname / issuer (":" / "%3A") *"%20" accountname`。

- **切分**：分隔符是**原始串**中首个 `:` 或 `%3A`（十六进制大小写不敏感），其后紧邻的空格与
  `%20` 都是 padding；没有分隔符时整段就是 account。判定与 query 里有没有 `issuer` 无关
  （`issuer` 参数仍作为取值优先）。
- **两侧同口径（fail-closed）**：`account` 缺失 / 为空 / 含冒号、label 段不可百分号编码
  （孤立代理字符）、已知 query 参数（`secret` / `issuer` / `algorithm` / `digits` / `period` /
  `counter`）重复出现 → `INVALID_OTPAUTH_URI`。因此 `build(parse(uri))` 恒不抛错。
- **label 前缀可省略**：`issuer` 含冒号（`issuer` **参数**是 `pchar`，允许冒号；label 前缀
  不允许），或 `account` 以空格开头（前缀形态下会被当 padding 剥掉）时，`build` 只写
  `issuer=` 参数、不写 label 前缀。
- **已知偏离（宽容超集）**：分隔符后的**原始空格**也按 padding 剥离。ABNF 只写了 `%20`，
  而原始空格本身不是合法 URI 字符 —— 真实签发方确实会这么写，故容忍。需要严格请自行预清洗。

## RFC 符合性

- **RFC 4226 §4 R6 —— secret 长度**：RFC 建议至少 128 bit（推荐 160 bit）。本库默认不强制（`minSecretBits` 默认 `0`），因为大量存量后端密钥只有 80 bit（10 字节）；需要时显式设 `minSecretBits: 128` 启用该校验，`Secret.bitLength` 可自省强度。
- **RFC 4226 §5.3 —— 6/7/8 位**：`digits` 仅接受 6、7、8，其余抛 `INVALID_DIGITS`。
- **RFC 6238 §4.2 —— T 超过 32 位**：时间步计数器使用安全整数运算（上限 2^53-1）；官方向量至 `T = 20000000000` 已由测试套件覆盖。
- **RFC 6238 §5.2 —— 30 秒步长与网络延迟**：默认周期 30 秒。RFC 6238 §5.2 预期最多 1 个时间步的网络延迟——`verify` 默认 `window: 0`（严格，默认安全）；要复现服务端接受范围须显式传 `window: 1`。
- **RFC 6238 §6 —— 重新同步**：`verify` 返回漂移 delta，`syncClockOffset(delta)` 以 `+=` 应用，校验方借此跟踪码源时钟漂移。
- **RFC 6238 §1.2 —— 算法**：SHA1 是所有实现必须支持的互操作默认；SHA256/SHA512 为可选。本库三者均支持。
- **RFC 4226 §7.3 —— throttling**：失败退避/锁定属校验服务端职责，**本库不提供**。

## 错误处理与故障排查

一切失败均抛 `OtpError`，携带固定 `code`（字符串）；错误消息绝不包含 secret、token 或密钥材料。下表覆盖全部 22 个错误码（`OtpErrorCode` 经 barrel 导出；取值镜像自共享 core，并由仓库守卫逐项对拍）。`NOT_IMPLEMENTED` 只是「枚举映射不到」时的兜底——库内不抛出，`OtpError.codeString` 始终保留原始错误码字符串（`name` 固定为 `OtpError`，用于 provider 错误契约）。

| `OtpErrorCode`             | 现象                                          | 根因                                                                                                                                                                                                                                                | 处置                                                                              |
| -------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `EMPTY_SECRET`             | 构造 / URI 解析抛错，secret 为空              | secret 缺失或空串（含 0 字节容器）                                                                                                                                                                                                                  | 提供非空 base32 secret                                                            |
| `INVALID_SECRET_CONTAINER` | `fromBase32` / `fromBytes` / `build` 拒绝入参 | secret 容器类型不对：`fromBase32` 入参不是字符串；`fromBytes` 入参不是 8 位无符号视图（`Uint8Array` / `Uint8ClampedArray`）或 `ArrayBuffer`（如字符串、array-like、`null`、`DataView`、`Int8Array`、`Uint16Array`）；`build` 的 `secret` 不是字符串 | `fromBase32` / `build` 传字符串；平台随机字节包成 `new Uint8Array(buffer)` 再传入 |
| `INVALID_BASE32_CHAR`      | secret 含非法字符                             | 字符不在 base32 字母表                                                                                                                                                                                                                              | 仅使用 `A–Z` 与 `2–7`                                                             |
| `SECRET_TOO_SHORT`         | secret 解码后不足 1 字节                      | base32 串过短                                                                                                                                                                                                                                       | 至少提供 2 个字符（1 字节；8 个字符会得到 5 字节）                                |
| `INVALID_BASE32_PADDING`   | 仅 `{ strict: true }`：secret 不是规范 base32 | 尾长 ∉ `{0,2,4,5,7}`，或末字符填充位非 0                                                                                                                                                                                                            | 用 `secret.toBase32()` 重新编码；或去掉 `strict` 使用宽松模式                     |
| `SECRET_TOO_WEAK`          | `minSecretBits` 校验失败（仅强度问题）        | `secret.bitLength < minSecretBits`                                                                                                                                                                                                                  | 换更强的密钥或调低 `minSecretBits`                                                |
| `INVALID_SECRET_LENGTH`    | `Secret.generate(bytes)` 拒绝该长度           | `bytes` 不是 `[1, 4096]` 内的整数（平台随机源同码）                                                                                                                                                                                                 | 传 `[1, 4096]` 内的整数                                                           |
| `INVALID_MIN_SECRET_BITS`  | `minSecretBits` 被拒绝                        | 不是非负安全整数（fail-closed；`NaN` 绝不静默关闭强度校验）                                                                                                                                                                                         | 传非负安全整数，或省略该选项                                                      |
| `INVALID_ALGORITHM`        | 算法不被接受                                  | 非 SHA1 / SHA256 / SHA512                                                                                                                                                                                                                           | 使用三种受支持算法之一                                                            |
| `INVALID_DIGITS`           | 位数不被接受                                  | 非 6 / 7 / 8                                                                                                                                                                                                                                        | 使用 6、7 或 8                                                                    |
| `INVALID_PERIOD`           | 周期不被接受                                  | 不是正安全整数                                                                                                                                                                                                                                      | 使用正整数秒                                                                      |
| `INVALID_T0`               | `t0` 不被接受                                 | 不是非负安全整数                                                                                                                                                                                                                                    | 使用 ≥0 整数（秒）                                                                |
| `INVALID_COUNTER`          | 计数器不被接受                                | 非 ≥0 整数，或超过 2^53-1                                                                                                                                                                                                                           | 使用 `[0, 2^53-1]` 内的合法值                                                     |
| `INVALID_TIMESTAMP`        | 时间戳不被接受                                | 不是非负安全整数（epoch 0 = 1970-01-01 合法）                                                                                                                                                                                                       | 使用合法的非负 epoch 毫秒时间戳                                                   |
| `INVALID_CLOCK_OFFSET`     | 时钟偏移不被接受                              | `clockOffsetMs` 不是安全整数（构造期同样校验）、`syncClockOffset` 的 delta 非安全整数 / 累加溢出，或偏移使 `timestamp`/当前时刻变为负值或超出安全整数范围                                                                                           | 用安全整数偏移与 delta，且结果保持非负安全整数                                    |
| `INVALID_WINDOW`           | 窗口不被接受                                  | 不是 `[0, 10]`（`MAX_VERIFY_WINDOW`）内的整数                                                                                                                                                                                                       | 漂移窗口保持小（通常 ≤ 1–2）                                                      |
| `INVALID_TOKEN`            | token 格式非法                                | 不是字符串，或非纯数字，或长度 ≠ `digits`                                                                                                                                                                                                           | 调用 `verify` 前先校验用户输入                                                    |
| `CRYPTO_FAILED`            | provider 失败                                 | 平台 `cryptoFramework` 异常                                                                                                                                                                                                                         | 检查系统能力后重试；错误文案固定，不泄漏密钥材料                                  |
| `CRYPTO_NOT_INITIALIZED`   | crypto 注册表未注册                           | 经深路径导入公开类且未注入 provider，默认注册从未执行                                                                                                                                                                                               | 从包 barrel（`@yansongda/otp`）导入以自动触发 `installCryptoDefaults()`           |
| `INVALID_OTPAUTH_URI`      | URI 非法                                      | 不是字符串、不以 `otpauth://` 开头（大小写不敏感）、已知 query 参数重复、label 非法（`account` 缺失 / 为空 / 含冒号，或 label 段无法百分号编码），或 build 的 `issuer`·`account` 非字符串 / 无法百分号编码                                          | 提供合法 `otpauth://` URI；label 参数传可编码的字符串                             |
| `UNSUPPORTED_OTPAUTH_TYPE` | URI 类型不支持                                | 类型非 `totp` / `hotp`                                                                                                                                                                                                                              | 使用 `totp` 或 `hotp`                                                             |
| `NOT_IMPLEMENTED`          | （从不抛出）                                  | 内部预留占位                                                                                                                                                                                                                                        | 无需处理                                                                          |

## 测试与限制说明

- **本地单测（Local Test）覆盖 kit-free 全链路**：Base32、counter/truncate/digits 原语、时间步计算、OTP 引擎、`Secret`、`OTPAuthURI` 与 `HOTP`/`TOTP` 公开类——全部经注入测试 fixture（伪 HMAC provider 与伪随机源）。RFC 4226 Appendix D（10 条）与 RFC 6238 Appendix B（18 条）全量官方向量通过。
- **真实 crypto 路径由设备端用例覆盖（PC 无法执行）**：HarmonyOS Local Test 无法执行真实系统 crypto——`@kit.CryptoArchitectureKit` 可 import 但调用返回空数据。因此**真实 crypto 路径**（`CryptoFrameworkHmac` / `CryptoFrameworkRandom`）与 **barrel 注册链路**（`Index.ets` → `installCryptoDefaults()`）由 `ohosTest` 设备套件（`CryptoAdapter.test.ets`）覆盖，需要设备/模拟器；该套件已在 HarmonyOS 模拟器上全绿——含 3 条 HMAC digest、RFC 4226 Appendix D / RFC 6238 Appendix B 全量向量，以及不注入 fixture 的默认 provider 链路。用例条数不在此处重复，以守卫脚本 `scripts/ci/check-invariants.mjs` 的 BASELINE 为单一来源。
- 本库不宣称任何未经本地套件实际执行的覆盖率数字。

## 已知限制

- **counter ≤ 2^53-1**：ArkTS `number` 精确整数上限为 53 位。`2^53-1` 步 × 30 秒 ≈ 8.5×10⁹ 年，实践中不可触及，故不提供 BigInt 支持；超限抛 `INVALID_COUNTER`。
- **`otpauth://` 并非 RFC**：遵循 Google Authenticator Key URI Format 这一事实标准（IANA Provisional #13829 注册）。
- **未知 query 参数与 type 不适用的参数被忽略**（TOTP 的 `counter`、HOTP 的 `period`；最大化互操作）。
- **脱敏是安全网而非日志许可**：`Secret.toJSON()` 返回 `'[REDACTED]'` 保证 `JSON.stringify` 不泄漏密钥，但你仍不得主动把 secret 交给日志或上报。
- **不提供**：Steam Guard、SHA224 / SHA384 / SM3、BigInt / 完整 64 位 counter、throttling（RFC 4226 §7.3，服务端职责）、二维码渲染与扫码。
- **默认严格校验**：`verify` 使用 `window: 0`；相邻时间步的 token 返回 `null`，除非显式传 window。
- **window 上限 10**：窗口 w 时 verify 执行 2w+1 次 HMAC（每次重建 SymKey/Mac），因此 `window` 上限为 `MAX_VERIFY_WINDOW = 10`（超出抛 `INVALID_WINDOW`）；动态验证码 ±3 步已很宽松，调用方仍应保持小窗口（通常 ≤1-2 步）。需要更大跨度（如服务端 HOTP resync）时**不要**放开上限：按 counter 迭代 `hotp.verify(token, { counter, window: 0 })`。
- **`verify` 的 `options` 必须是对象**：只读取对象形态的 `options`；`null` 或其他非对象值（裸数字 / 字符串）等价于未传，裸数字不会被当作 `window`，开窗口必须显式传 `{ window: 1 }`。
- **鸿蒙 `sourceMapsPath` 构建告警**：本包以 release 字节码 HAR 发布，按官方默认不配置 `arkOptions.packSourceMap`（release 默认 `false`），因此包内不带 sourceMap。下游每次 ArkTS 编译可能打印 `ArkTS:WARN Property 'sourceMapsPath' not found in '@yansongda/otp'.`；该告警非阻断、可忽略。需要还原本库堆栈时由发布方用归档的 `mapping/sourceMaps.map` 二次解析，而不是在发布包内携带 sourceMap。

## 安全说明

- **不使用 `@security/no-unsafe-mac` 豁免**。本库有意使用 HMAC——它是 RFC 6238 §1.2 为 TOTP（以及 RFC 4226 为 HOTP）规定的算法——且未添加任何 lint 豁免注释来掩盖该用法。
- token 比对为恒定时间（异或累加、不提前返回），`verify` 扫完全部窗口才返回（HMAC 次数只由 `window` 决定：`1 + 2w`）。
- 错误消息为固定文案，绝不包含 secret、token 或派生密钥。

## 发布前检查清单

- [ ] 四件套非空：`oh-package.json5`、`README.md`、`CHANGELOG.md`、`LICENSE`
- [ ] `README.md` 含安装命令 `ohpm install @yansongda/otp`
- [ ] `CHANGELOG.md` 含当前版本号
- [ ] `dependencies` 为空（`{}`）——零运行时依赖
- [ ] `ohpm prepublish <har>` 本地预检通过
- [ ] 注意：已发布版本不可覆盖、不可复用——请发新版本

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
