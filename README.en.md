<div align="center">
  <img src="src/assets/nexora.svg" width="80" alt="Nexora">
  <h1>Nexora</h1>
  <p>A desktop workspace for databases, remote hosts and technical notes.</p>
  <p><a href="README.md">简体中文</a> · <a href="https://github.com/lixinxins/Nexora/releases/latest">Downloads</a> · <a href="https://github.com/lixinxins/Nexora/issues">Report an issue</a></p>
</div>

Nexora brings SQL, SSH, SFTP, remote desktops and Markdown into one application built with React 19, Tauri 2 and Rust. Start with a table in an ER diagram, inspect its rows, then open a terminal to check logs on the host.

![SQL editor showing the top ten customers by total value of completed orders](docs/screenshots/query.png)

The query ranks customers by the total value of completed orders. Compare the order count, total and average in the results below the editor.

## Install v0.1.0

| Platform | Download | Notes |
| --- | --- | --- |
| Windows x64 | [NSIS installer](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_x64-setup.exe) | Unsigned |
| macOS 12+ on Apple Silicon | [Disk image](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_arm64.dmg) | Drag Nexora to Applications. Ad hoc signed and not notarized. |
| Debian or Ubuntu x64 | [Debian package](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/Nexora_0.1.0_amd64.deb) | Run `sudo apt install ./Nexora_0.1.0_amd64.deb` in the download directory. Requires WebKitGTK 4.1 and OpenSSL 3. |

Check the download against [SHA256SUMS.txt](https://github.com/lixinxins/Nexora/releases/download/v0.1.0/SHA256SUMS.txt). The Windows and Linux packages were cross-compiled and inspected. Installation on those operating systems has not been tested.

## Screenshots

All screenshots use the browser demo with sample data and a simulated SSH host. Select an image to see it at full size.

| **Browse individual orders**<br>[![Browse individual orders](docs/screenshots/orders.png)](docs/screenshots/orders.png)<br>Open `orders` to compare completed, processing and unpaid orders. | **Chart query results**<br>[![Chart query results](docs/screenshots/chart.png)](docs/screenshots/chart.png)<br>Group order amounts by day, switch to the chart tab and export the plot as SVG. |
| --- | --- |
| **Trace a foreign key**<br>[![Trace a foreign key](docs/screenshots/er.png)](docs/screenshots/er.png)<br>Generate an ER diagram to see how `tasks.project_id` references `projects.id`. | **Use SSH and SFTP side by side**<br>[![Use SSH and SFTP side by side](docs/screenshots/ssh.png)](docs/screenshots/ssh.png)<br>Run `pwd` and `ls` in the demo terminal and compare the output with the file panel. |

**Turn a query into a runbook**

[![Turn a query into a runbook](docs/screenshots/markdown.png)](docs/screenshots/markdown.png)

Document the reporting rules, column names and SQL in Markdown. Split view shows the rendered table and lets you send SQL blocks to the query editor.

## What you can do

- **Explore databases.** Browse tables, run queries and inspect history. SQLite, MySQL and PostgreSQL support table design and editable grids. MariaDB, TiDB and Kingbase use compatible drivers.
- **Query other engines.** DuckDB, SQL Server, ClickHouse and DM support read-only result grids. DM needs the local client and `dmPython`. Redis and MongoDB have dedicated browsers and command support.
- **Compare and transfer.** Review schema differences, map columns and compare records by key. A transfer can commit some tables before a later table fails. Verify the destination before retrying.
- **Work remotely.** Split SSH sessions, monitor Linux hosts, transfer files over SFTP and connect to Windows through RDP. Review a diff before saving remote text files.
- **Organize notes.** Search local document folders, edit Markdown and export documents with external tools.

## Try the sample workspace

Use Node.js 22.12 or newer and npm.

```sh
git clone https://github.com/lixinxins/Nexora.git
cd Nexora
npm ci
npm run dev
```

Open [the local workspace](http://127.0.0.1:1420) and run this query in the sample database.

```sql
SELECT p.name, COUNT(t.id) AS task_count
FROM projects AS p
LEFT JOIN tasks AS t ON t.project_id = p.id
GROUP BY p.id, p.name
ORDER BY task_count DESC, p.name;
```

The browser demo runs SQLite in memory and resets on reload. For real connections, install Rust, CMake and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), then run `npm run desktop`. Use `npm run build:desktop` to package the app on your host platform.

## Local data and support

The application stores connection metadata, queries and task history in a local SQLite file. Saved passwords use the system credential store. Keep configuration files and unredacted logs out of public issues. Include the app version, OS, database engine and steps to reproduce when reporting a problem.

[Developer guide in Chinese](docs/GUIDE.md) · [MIT license](LICENSE)
