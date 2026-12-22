<div align="center">
  <img src="src/assets/nexora.svg" width="80" alt="Nexora">
  <h1>Nexora</h1>
  <p>在一个桌面工作台里查询数据库、管理远程主机、整理技术文档。</p>
  <p><a href="https://github.com/lixinxins/Nexora/releases/latest">下载安装包</a> · <a href="docs/GUIDE.md">功能与开发指南</a> · <a href="README.en.md">English</a> · <a href="https://github.com/lixinxins/Nexora/issues">反馈问题</a></p>
</div>

Nexora 面向需要在数据库、服务器和项目文档之间切换的开发者与运维人员。你可以从一张 ER 关系图打开表设计，在查询编辑器里核实数据，再通过 SSH 查看远端日志。连接、常用查询和任务记录保存在本机。

桌面应用基于 **Tauri 2、Rust 和 React 19**。想先熟悉界面，可以在浏览器中运行内置示例库，无需准备数据库服务器。

## 下载与安装

| 平台 | v0.1.0 安装包 | 安装说明 |
| --- | --- | --- |
| Windows x64 | [EXE 安装程序](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_x64-setup.exe) | 运行安装向导。安装包未做代码签名。 |
| macOS 12+ · Apple Silicon | [DMG 磁盘映像](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_arm64.dmg) | 将 Nexora 拖入「应用程序」。使用本地临时签名，未经 Apple 公证。 |
| Debian / Ubuntu x64 | [DEB 软件包](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_amd64.deb) | 在下载目录执行 `sudo apt install ./Nexora_0.1.0_amd64.deb`。需要发行版提供 WebKitGTK 4.1 和 OpenSSL 3。 |

安装前请对照 [SHA-256 校验值](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/SHA256SUMS.txt) 检查文件。Windows 和 Linux 版本由交叉编译生成，已核对包内文件，尚未在对应系统上实机安装验证。

## 可以用它做什么

| 工作场景 | 可用功能 |
| --- | --- |
| 查数据 | 编写 SQL，浏览结果，筛选和排序，查看执行历史，分批导出。支持的驱动可在事务内使用保存点。 |
| 理解表结构 | 生成 ER 关系图，双击表节点打开数据，选中表后进入设计器，或导出数据字典。 |
| 迁移与核对 | 对比表结构和数据，预览差异，配置字段映射。部分表已提交时，可根据任务记录重试未提交的表。 |
| 排查服务器问题 | 在 SSH 分屏中执行命令、查看资源占用，通过 SFTP 上传、下载和对比保存远端文本。也能在标签页内连接 Windows 远程桌面。 |
| 整理文档 | 管理本地文档目录，搜索文件内容，编辑 Markdown，按需导出 PDF 或 Word。 |

### 数据库支持

- **SQLite、MySQL、PostgreSQL** 支持查询、表数据编辑和表结构设计。MariaDB、TiDB、人大金仓复用兼容驱动。
- **DuckDB、SQL Server、ClickHouse、达梦** 支持查询和浏览。结果表格只读，达梦还需要本地客户端和 `dmPython`。
- **Redis、MongoDB** 分别提供键浏览、集合分页和原生命令执行。

各驱动的编辑、事务和导出能力不同，详见[驱动能力与限制](docs/GUIDE.md#桌面端功能范围)。对生产库执行迁移或结构变更前，请在测试库预演并检查备份。

## 用示例库跑一次查询

准备 Node.js 22.12+ 和 npm，在终端执行以下命令。

```sh
git clone https://github.com/lixinxins/Nexora.git
cd Nexora
npm ci
npm run dev
```

打开 [本地工作台](http://127.0.0.1:1420)，在示例库中新建查询。下面的语句按项目统计任务数量。

```sql
SELECT p.name, COUNT(t.id) AS task_count
FROM projects AS p
LEFT JOIN tasks AS t ON t.project_id = p.id
GROUP BY p.id, p.name
ORDER BY task_count DESC, p.name;
```

默认示例数据会返回三个项目，其中「工作台」有两项任务。浏览器模拟环境使用 SQLite 语法，刷新会重置示例数据。真实数据库、SSH 和 RDP 需要桌面版。

## 从源码启动桌面版

安装 Rust、CMake 和对应平台的 [Tauri 开发依赖](https://v2.tauri.app/start/prerequisites/)，在项目根目录执行 `npm run desktop`。该命令同时启动 Vite 和桌面进程。首次构建会编译 DuckDB 和 Opus，建议预留充足的磁盘空间。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建前端 |
| `npm run build:desktop` | 构建当前平台桌面应用 |
| `npm run package:mac` | 在 Apple Silicon Mac 上生成并检查 DMG |
| `node --test tests/*.test.js` | 运行前端与接口约定测试 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | 运行 Rust 库测试 |

## 数据存放与问题反馈

桌面端将连接信息、查询历史和工具配置存入本机的 `nexora.sqlite`。勾选保存密码时，应用使用系统凭据库。配置库和日志可能含 SQL、主机名或业务数据，请勿直接上传到公开 Issue。

反馈问题时请附上应用版本、操作系统、数据库类型、复现步骤和脱敏后的错误信息。涉及凭据或敏感数据时，请通过应用「关于 Nexora」中的联系方式私下反馈。

[开发与功能参考](docs/GUIDE.md) · [手动验证清单](docs/手动验证清单.md) · [版本记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
