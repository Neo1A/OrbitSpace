<p align="center">
  <img src="src-tauri/icons/icon.png" width="80" alt="OrbitSpace 应用图标">
</p>

# OrbitSpace

OrbitSpace 是一款 Windows 磁盘空间分析工具。选中磁盘或文件夹，就能看到哪些目录占用最多空间，再逐层点进去找到具体文件。扫描在本机完成，**只读分析，不会修改或删除文件**。

**v0.1.0 · Windows x64 预览版**　[下载免安装 ZIP](https://github.com/Neo1A/OrbitSpace/releases/download/v0.1.0/OrbitSpace-v0.1.0-windows-x64.zip) · [版本说明与校验值](https://github.com/Neo1A/OrbitSpace/releases/tag/v0.1.0) ·　[从源码启动](#从源码启动) · [使用说明](#使用说明) · [统计口径](#统计口径) · [反馈问题](https://github.com/Neo1A/OrbitSpace/issues)

## 下载与启动

完整解压 ZIP，在解压目录中运行 `OrbitSpace.exe`。保留同目录的 `WebView2Loader.dll`。如果系统缺少 WebView2，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。

首次使用建议选择普通扫描。程序不改动扫描对象，快速树可能在本机保存加密索引。详见下方的 USN 增量索引说明。

## 使用说明

1. **选择目标。** 在左侧选盘符，或在「聚焦路径」中输入完整的本地目录，例如 `D:\Projects`。蓝框表示下次扫描目标，左侧光条标记当前结果所属的卷。
2. **扫描并查看占用。** 选择「普通」并启动扫描。按「实际分配」从大到小排序，进入大目录逐层查看。用「逻辑长度」对照文件本身的大小。
3. **检查结果。** 打开「诊断详情」，查看错误、估算、跳过项和实际扫描模式。如果总量与系统显示不同，请先查看下方的统计口径。
4. **重复扫描 NTFS 整盘。** 选中盘符根目录，启用管理员扫描并通过 Windows 授权，再选「快速树」。后续扫描可复用未变化的目录。要重新逐项枚举，请切回普通模式。

<details>
<summary>查看早期界面示例（当前版本的布局和按钮已有调整）</summary>

![磁盘概览](docs/images/overview.png)

![按实际占用排序的目录列表](docs/images/results.png)

示例中的 `O:\` 是临时映射的目录。110 个文件共占用 92.3 MB，其中「视频素材」占 54.47 MB，约为总量的 59%。

</details>

## 统计口径

- **逻辑大小**按每个文件路径的长度累加。一个文件有多个硬链接时，每条路径都计入逻辑大小。
- **磁盘占用**按文件实际分配的空间累加。能识别出硬链接时，空间归给扫描中首次遇到的路径。压缩文件、稀疏文件和硬链接都可能让这两列数值不同。
- **跳过、错误和估算**分别表示主动略过的条目、读取失败的项目和无法取得分配信息而改用逻辑长度的文件。估算可能造成重复计量。

扫描默认跳过重解析点，包括符号链接和目录联接。文件系统元数据、无权读取的目录和扫描期间的文件变化都会影响汇总，因此整盘扫描值可能与 Windows 显示的已用空间不同。

### 何时使用 NTFS 快速树

日常使用建议保留默认的**批量目录扫描**。目录较多时，引擎用最多 8 个后台线程预读子目录，并按固定顺序汇总。并行读取不会改变同一棵静态目录树中硬链接的空间归属。

「NTFS 快速树」适用于 NTFS 卷根目录，例如 `C:\`。点击「启用管理员扫描」，确认 Windows UAC 后选择快速树。关闭应用会结束管理员进程。取消授权仍可使用普通模式。

#### USN 增量索引

- **USN 建库**。首次读取 Windows 实时目录，保存扫描开始前的 USN 日志位置。扫描期间发生的变化会在下一次重放。
- **USN 增量**。重新打开目录核对权限、文件标识和写入时间。发生变化的父目录、硬链接所在目录和不适合缓存的条目重新读取。未变化的目录可复用列表。每次都重新汇总占用和硬链接归属。
- **USN 恢复**。重启后加载上次保存的索引，并补读日志。诊断里的索引命中和命中目录分别表示复用的文件条目数和目录数。变更数是日志记录条数，可能多次涉及同一个文件。

索引包含目录条目名称、文件标识、时间、属性与大小，不包含文件内容。后台进程用当前 Windows 用户的 DPAPI 加密，由桌面进程原子写入 `%LOCALAPPDATA%\OrbitSpace\volume-v1.bin`，只保留一个卷。首次建库后保存，后续扫描间隔满五分钟时更新。关闭应用后删除此文件可清除索引。打开中的文件可能尚未产生完整的日志记录。需要重新逐项核对时使用普通扫描。

卷标识或日志标识不匹配、日志截断、变更过多或索引损坏时重新建库。程序不会开启或修改系统 USN 日志。日志不可用时尝试原有主文件表（MFT）核验路径，无法读取索引时回退到普通枚举。目录扫描并非原子快照。请仅扫描可信的本地目录。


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
cargo test --locked -p orbit-engine
pnpm run build
cargo build --locked -p orbitspace
.\target\debug\orbitspace.exe
```

桌面构建会嵌入前端产物，因此需要先生成 `dist`。当前配置不生成安装包。Windows GNU 工具链还需配置链接器和资源编译工具，直接使用 GNU 模式的 LLD 时请参阅 [build.rs](src-tauri/build.rs)。

### 复测扫描速度

选择内容稳定的本地目录，使用同一版本的 Rust 和相同的权限运行。下面的命令先预热一次，再计时 9 次。

```powershell
cargo run --release --locked -p orbit-engine --example scan_bench -- "D:\Projects" 9
```

`median_ms` 是引擎扫描耗时的中位数，不含窗口绘制和结果校验。比较新旧版本时，核对文件数、目录数、占用字节、硬链接数、跳过项和错误数，并检查逐行计算的 `digest` 是否一致。目录发生变化时请重新测量。测试快速树时请使用 NTFS 卷根路径，在次数后追加 `--fast`，并查看 `mode` 是否回退。

<details>
<summary>项目结构与验证范围</summary>

| 目录 | 职责 |
| --- | --- |
| [engine](engine/src) | Rust 扫描引擎、Windows 文件信息读取、NTFS 记录解析、空间汇总和分页 |
| [src-tauri](src-tauri/src) | 桌面窗口、后台任务、进度事件和取消控制 |
| [src](src) | React 与 TypeScript 界面、容量图、目录浏览和筛选 |

Windows x64 引擎测试覆盖异常记录、目录关联、跨目录硬链接、并行预读与逐文件对照、取消和分页。还需专项验证压缩与稀疏文件、权限边界、扫描中的文件变化和大卷内存峰值。

</details>

## 反馈与许可

[提交问题](https://github.com/Neo1A/OrbitSpace/issues) 时，请附上 Windows 版本、扫描模式、复现步骤和扫描摘要。分享截图前请遮挡用户名、完整路径和敏感文件名。

OrbitSpace 由 Neo1A 独立维护。项目尚未声明整体许可证。
