# Dida for Obsidian

**把滴答清单任务带进 Obsidian，但不接管你的知识库。**

Dida for Obsidian 是一个轻量的 Dida365 / TickTick 侧边栏插件。滴答清单负责任务，Obsidian 负责日历、笔记与复盘。

> 当前版本：0.2.0-dev。任务日历与基础任务操作已接入 API；滴答 NOTE 双向同步已加入首版实现，仍需使用真实账号验证不同区域和 NOTE 清单。请先备份 Vault，并从少量测试数据开始。

## 设计原则

- 小而美：日历、当天任务、添加任务和周报是主要界面。
- 原生优先：使用 Obsidian ItemView 和 Vault API，独立停靠在右侧，不依赖 Calendar、Tasks、Dataview 或 Templater。
- 数据边界清楚：普通任务留在滴答清单；NOTE 同步为 Markdown；普通 Obsidian 笔记不会自动上传。
- 不破坏原文：遇到无法安全转换的 Markdown，跳过并提示，不静默删除或覆盖。

## 功能

### 独立日历
- 日、周、月、年四种视图。
- 独立右侧工作区面板，可从 Ribbon 或命令面板打开。
- 月视图左侧显示 ISO 周数，点击周数可打开或创建周报。
- 选择日期后，下方只显示当天任务。
- 日视图可拖动时间段创建任务；周视图可跨天拖动选择时间范围。
- 已有任务可拖到其他日期或时间段调整安排。

### 任务管理
- 直接粘贴 dp_ API 口令，不需要 Client ID、Client Secret 或自定义密钥名称。
- 读取滴答清单与任务；在 Obsidian 中添加、完成和修改任务。
- 任务详情支持标题、优先级、开始/结束日期、开始/结束时间、全天状态及重复规则。
- 重复任务显示循环标记和可读规则；无法识别的规则保留原始 RRULE。
- 任务颜色跟随所属清单颜色；已完成任务统一显示灰色。
- 任务可关联 Vault 中的一篇 Markdown 笔记；点击关联入口即可打开。关联只保存路径，不复制或改写笔记正文。

### 工作周报
- 周报目录、命名模板和默认后缀均可自定义。
- 默认命名模板：{weekYear}W{weekNo}-{suffix}，例如 2026W14-本周复盘.md。
- 使用 ISO 8601 周数，跨年周按 ISO 周所属年份命名。
- 查询所选周已完成任务，并按滴答清单分组归档。
- 归档只替换 dida:weekly-completed 标记区块；区块外的手写内容不会被改动。
- 重复归档会更新同一区块，不会反复追加重复任务。

### 滴答 NOTE 与 Obsidian Markdown 双向同步
- 在设置中选择一个类型为 NOTE 的滴答清单。
- 远端 NOTE 拉取到自定义目录，默认 滴答同步/笔记/，每条 NOTE 对应一篇 Markdown 文件。
- 使用插件本地映射保存滴答 NOTE ID、文件路径、上次共同正文哈希和标题。
- 上传当前笔记可将当前打开的 Markdown 创建为滴答 NOTE；已关联文件再次执行时进入同步。
- 本地和远端同时修改时标记冲突，保留双方内容，不自动择一覆盖。
- 推送后回读滴答 NOTE 验证标题和正文；未确认成功前不前移同步基准。
- 远端 NOTE 消失时只标记缺失，不删除本地文件；本地文件丢失也不会删除远端 NOTE。
- Obsidian 双链、嵌入、图片、HTML、Callout、代码块、表格、Templater 和 YAML 属性等无法确认可无损转换的内容，会阻止本地正文推送并说明原因。

> NOTE 类型任务通过滴答任务 API 的 kind: NOTE 与 /task/filter 读写。这一能力在 DidaSync 等实现中已有实践，但并非所有 NOTE 行为都由滴答公开 REST 文档完整保证。遇到接口差异时，插件会报错并保留本地内容；请先用单独测试 NOTE 清单验证。

## 数据存储与管理

| 数据 | 保存位置 | 说明 |
| --- | --- | --- |
| 普通任务 | 滴答清单云端 | 滴答是任务主数据源；插件界面可添加、完成和修改支持字段 |
| 任务与清单缓存 | .obsidian/plugins/dida-obsidian/data.json | 用于显示和同步，远端为准 |
| 任务/笔记关联索引 | 插件 data.json | 保存远端 ID 与 Markdown 路径 |
| NOTE 同步文件 | 用户设置的 NOTE 文件夹 | 普通 Markdown，可直接在文件管理器管理 |
| 周报 | 用户自定义文件夹 | 普通 Markdown，可自由编辑 |
| API 口令 | Obsidian SecretStorage | 不写入普通插件配置 JSON |

普通任务可以在滴答清单 App 或插件日历中管理。NOTE 和周报是普通 Markdown 文件，可以直接在 Obsidian 中打开、编辑、移动和备份。data.json 是插件内部缓存与索引，不建议手工修改。

## 安装

1. 下载本仓库中的安装包，或下载 main.js、manifest.json、styles.css。
2. 在 Vault 中创建 .obsidian/plugins/dida-obsidian/。
3. 将三个插件文件放入该目录。
4. 在 Obsidian「设置 → 第三方插件」中启用 Dida for Obsidian。
5. 打开插件设置，直接粘贴 dp_ 开头的 API 口令并保存连接。
6. 使用 NOTE 同步前，在滴答清单中准备一个 NOTE 类型清单，并在插件设置中选择它。

当前最低 Obsidian 版本为 1.11.4，以使用 SecretStorage 安全保存口令。

## 命令

- 打开滴答日历
- 同步滴答任务
- 添加滴答任务
- 同步滴答 NOTE 与 Obsidian
- 上传当前笔记为滴答 NOTE

## 同步安全边界

1. 不扫描整个 Vault，不自动上传普通笔记。
2. 新拉取 NOTE 只创建新文件；同名文件不会被覆盖，会自动生成不冲突的文件名。
3. 已关联 NOTE 的远端更新，只有在本地仍匹配上次同步基准时才写回。
4. 本地正文包含暂不支持的 Obsidian 语法时，阻止推送并提示；原文保留。
5. 本地与远端同时修改时标记冲突，不覆盖任一方。
6. 删除远端或本地文件不会触发对侧自动删除。
7. 任务清单读取不完整时保留上次缓存，不用部分响应覆盖。

## 开发与测试

当前代码使用原生 JavaScript，无构建步骤：

    npm run check
    npm test

完整测试步骤见 TESTING.md；版本记录见 CHANGELOG.md；同步边界见 docs/DATA-AND-SYNC.md。

## 许可证

MIT，见 LICENSE。
