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
