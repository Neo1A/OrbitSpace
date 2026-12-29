# 开发与测试

[返回首页](../README.md) · [扫描指南](guide.md) · [文件分类、云端校验与清理建议开发提案](file-classification.md)

## 从源码启动

以下命令在 Windows x64 的 PowerShell 中运行。请先准备 Git、Rust 稳定版（MSVC 工具链）、Visual Studio C++ 构建工具、Windows SDK、WebView2、Node.js 22.12+ 和 pnpm。

```powershell
git clone https://github.com/Neo1A/OrbitSpace.git
cd OrbitSpace
pnpm install --frozen-lockfile
pnpm run tauri dev --no-default-features
```

开发模式会启动 Vite 和桌面窗口。首次编译需要下载 Rust 依赖。使用期间请保持终端开启。

### 测试和本地构建

```powershell
pnpm run test:usage
pnpm run test:motion
cargo test --locked -p orbit-engine
pnpm run build
cargo build --locked -p orbitspace
.\target\debug\orbitspace.exe
```

桌面构建会嵌入前端产物，因此需要先生成 `dist`。当前配置不生成安装包。Windows GNU 工具链还需配置链接器和资源编译工具，直接使用 GNU 模式的 LLD 时请参阅 [build.rs](../src-tauri/build.rs)。

### 复测扫描速度

选择内容稳定的本地目录，使用同一版本的 Rust 和相同的权限运行。下面的命令先预热一次，再计时 9 次。

```powershell
cargo run --release --locked -p orbit-engine --example scan_bench -- "D:\Projects" 9
```

`median_ms` 是引擎扫描耗时的中位数，不含窗口绘制和结果校验。比较新旧版本时，核对文件数、目录数、占用字节、硬链接数、跳过项和错误数，并检查逐行计算的 `digest` 是否一致。目录发生变化时请重新测量。测试快速树时请使用 NTFS 卷根路径，在次数后追加 `--fast`，并查看 `mode` 是否回退。


## v0.1.1 稳定性回归

目录查询由 [前端状态模块](../src/scan-hooks.ts) 和 [桌面报告状态](../src-tauri/src/reports.rs) 协调。扫描任务、成功报告、查询和云端页面各自拥有独立标识。开始重扫立即作废在途查询。失败或取消后恢复上一次成功报告并重新取页。管理员进程断开后，对应的远程报告失效，需要重新扫描。本地扫描结果不会因无关辅助进程断开而失效。

普通扫描、管理员辅助进程与云端预览共用 [本地路径检查](../src-tauri/src/target.rs)。仅接受可用的本地盘符绝对目录，拒绝网络路径、设备路径、父级跳转和沿途重解析点。断开设备或访问失败时保留错误提示。

默认实际分配降序沿用扫描时的顺序。每份报告只保留最近一个非默认查询的有序节点编号，查询键包括目录、规范化搜索词、类型、排序列及方向，偏移量不参与。索引与键的缓冲区上限合计 16 MiB，超过上限仍可查询但不保留该次索引。该上限不包括报告、排序时的临时分配和界面内存。

### 可复现数据集

从项目根目录执行。生成器只创建新目录，拒绝覆盖已有目录。使用本机支持硬链接的卷。目标目录应位于开发和构建输出之外，避免同时写入测试数据。

```text
node tests/scan-fixture.mjs target/bench-mixed 10000 mixed
node tests/scan-fixture.mjs target/bench-wide 100000 wide
cargo run --release --locked -p orbit-engine --example scan_bench -- target/bench-mixed 9
cargo run --release --locked -p orbit-engine --example scan_bench -- target/bench-wide 9
```

可选规模为 10000、100000、500000、1000000。mixed 包含 32 层目录、硬链接和不同长度的文件，wide 将文件集中在一个目录。比较摘要时保持相同绝对路径、文件系统和工具链。Windows 下 peak_working_set_bytes 是整个基准进程的峰值工作集。sort_ms 计时根目录按名称首次排序并取页，cached_mean_ms 统计最多 100 次复用查询的均值，不计 IPC 和桌面渲染。

### 桌面交互测试

先执行前端生产构建。使用已安装的 Playwright 和 Edge 运行下列命令。如果 Playwright 未安装在项目依赖路径中，将其包目录的绝对路径作为脚本第一个参数。可通过 ORBIT_BROWSER 指定本机其他 Chromium 通道。

```text
cargo test --locked -p orbitspace
node tests/desktop.mjs
```

测试只加载 dist 和模拟 IPC。覆盖主题与图表切换、键盘搜索、排序分页、旧搜索晚返回、目录返回、取消和失败恢复、管理员进程断开及普通重扫。Rust 管道测试另行启动同一测试二进制验证真实 IPC。默认忽略两个访问生产服务的测试，无需真实账号。

## 项目结构与验证范围

| 目录 | 职责 |
| --- | --- |
| [engine](../engine/src) | Rust 扫描引擎、Windows 文件信息读取、NTFS 记录解析、空间汇总和分页 |
| [src-tauri](../src-tauri/src) | 桌面窗口、后台任务、进度事件和取消控制 |
| [src](../src) | React 与 TypeScript 界面、容量图、目录浏览和筛选 |

Windows x64 引擎测试覆盖异常记录、目录关联、跨目录硬链接、并行预读与逐文件对照、取消和分页。还需专项验证压缩与稀疏文件、权限边界、扫描中的文件变化和大卷内存峰值。

## 生成 Windows x64 发布程序

在项目根目录使用 x64 工具链执行以下命令。

```powershell
pnpm run build
cargo build --locked --release -p orbitspace
```

默认输出为 `target\release\orbitspace.exe`。修改前端后须重新生成 `dist`，再编译桌面程序。打包时保留构建目录中的 `WebView2Loader.dll`。发布时请随包附上 [LICENSE](../LICENSE)，核对第三方组件的许可声明，并按 GPLv3 第 6 条提供对应源码。请在独立目录解压验证，避免误用开发目录中的依赖。

排查增量扫描时，可从 [管理员进程](../src-tauri/src/admin.rs)、[扫描任务](../src-tauri/src/worker.rs) 和 [USN 索引](../engine/src/usn.rs) 入手。对比冷启动和重复扫描时，分别记录建库、恢复、增量或回退状态。


## v0.2.0 本地搜索与浏览

- 扫描完成后从面包屑旁的“搜索与大文件”进入。当前目录只查直接子项，含子目录模式从当前位置向下查，整个报告从扫描根开始。文件名默认按子串查询，含 `*` 或 `?` 时匹配整个名称。扩展名、排除目录名用逗号分隔，按名称忽略大小写匹配。
- 选择实际分配或逻辑大小后，MiB 上下限和降序排行使用同一口径。Top 100 和 Top 1,000 仅统计文件。指定“修改截止”可查找长期未修改的文件。起止日期按本地自然日计算，包含截止当天。目录和缺失时间显示未知，日期查询跳过未知值。旧 USN 缓存首次需重建。
- 搜索在本地报告上每批检查最多 32,768 个节点，取消后不再请求下一批。仅缓存最近一次查询的命中编号和范围标志，空间随节点数增长。每页最多 100 项，按报告编号打破大小相同的并列。切换页保留勾选，重新搜索清空。硬链接按报告归属只计一次实际分配。选中合计不能直接推断可释放空间。
- 选择结果可在底部查看快照属性、复制名称和路径或调用资源管理器。以目录重扫成功后替换整个报告。Alt + 左右方向键在报告内后退、前进。全目录环图取未筛选的前六项，以当前目录实际分配为分母，余量包含其他所有直接子项。
- Windows 本机回归命令为 `node tests/native-search.cjs <Playwright 模块路径> <免安装目录>`。仅对本地测试副本使用，脚本创建隔离的 WebView2 配置和两层样本，测试过程中开启本机临时调试端口。输出位于 target 下。


## v0.3.0 智能磁盘分析

扫描完成后在面包屑旁选择“智能分析”。分析覆盖当前目录及全部子目录，不受列表筛选、排序和分页影响。点击匹配项进入对应目录，再打开分析可查看该目录的结论。

- 只遍历不可变的本地报告。不会读取文件内容、重新枚举目录或向 Enterprise 发起查询。通过普通客户端获取 Windows 已知目录，管理员扫描也使用该组位置。报告和页面编号在分析前后均要校验。
- 九类按文件名与最后一个扩展名推断。普通 exe 归其他，仅带独立 setup、install、installer 名称片段的 exe 归入安装程序。类型不代表内容真实性。路径数和逻辑大小包含硬链接别名，实际分配沿用扫描报告的归属。子目录内的链接可能已在报告其他位置计入。
- 系统目录及 WinSxS 子树受保护，系统登记的个人文档子树仅查看。浏览器根据当前用户本地应用数据根和配置层级识别。项目按报告内同级清单识别，Cargo 与 Maven 清单并存时不推断 Cargo。单独扫描 target 或 node_modules 时若父级清单不在报告内，保留未知结论。
- 目录结果按分配量展示前 100 项，进入子目录后可继续分析。嵌套命中不累计。七套规则均不生成可清理候选，不提供删除操作。已知目录查询失败时无法依靠该位置确认身份。
- 回归测试覆盖七套规则的正反例、保护优先级、九类扩展名和工作进程通信。Windows 原生回归沿用上节命令，样本所在卷需支持硬链接，空间断言使用未压缩的常规 NTFS 分配。
