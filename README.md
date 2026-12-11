# CGPA Calculator

厦门大学马来西亚分校 CGPA 计算器，支持从教务系统自动抓取成绩、当前学期课程一键导入、图片 OCR 识别和手动录入，并提供智能重修规划、未来规划与实时成绩模拟。

## Features

### 成绩录入
- **教务系统联合同步** — 单次登录 `ac.xmu.edu.my` 同时抓取历史成绩与本学期已选课程（含 Lab + Lecture 合并、`(Group N)` 等冗余文本清洗），自动按 `courseCode` 识别重修课并替换上学期教务课表；任一页面登录同步后自动隐藏另一页面的重复登录入口
- **图片 OCR** — 上传成绩截图，Tesseract.js 自动识别课程、学分与绩点
- **手动录入** — 表单逐条添加，绩点下拉选择
- **成绩列表按学期倒序分组** — 每学期自动展示学期 GPA 与学分汇总
- **绩点直显** — 所有界面统一使用绩点（4.0 / 3.7 / 3.3 …），不再显示 letter grade，更直观

### CGPA 计算
- **实时计算** — 修改任意成绩立即重算，内置**学期 GPA & 累计 CGPA 双折线走势图**
- **重修覆盖与转学分分流** — 同一课程多次修读取较优成绩（option B）；完整支持 Pass/Fail（`P/S`）、免修（`EX`）、转专业转学分（`CT`）与原专业未转入课程（`excluded_transfer`），不计绩点但可核销培养方案学分；若选择放弃转学分、改为重修拿正式绩点，自动将学分新增计入 CGPA 分母
- **重修自动识别与成绩表搜索** — 支持按课名/课号搜索、按低分/不计绩点筛选、行内切换计入性质；顶部支持**全量本地数据一键备份 / 恢复 JSON**

### 重修规划
- **精准 ΔCGPA 性价比排序** — 基于有效去重成绩计算真实 `+0.XX CGPA` 提升量与重修后 CGPA，支持按原绩点筛选与排除不重修课
- **多门组合重修模拟 & 联动未来规划** — 勾选多门课自定义预期重修绩点实时测算组合提升（含转学分课重修拿绩点），一键加入/移出未来规划

### 未来规划 & Study Plan
- **专业培养方案（Study Plan）多格式导入** — 支持 PDF（坐标布局还原 XMUM 三栏 4 年培养方案）、DOC/DOCX、XLSX/CSV、JSON、图片（单学期、横向两学期、整学年一排及完整 4 年表截图）及剪贴板直接粘贴任意文件/截图/表格文本，支持可编辑预览、按类别毕业学分汇总与 JSON 导出共享
- **统一勾选 / 取消选中交互** — Study Plan 面板、重修规划页与下方「规划课程列表」均支持非破坏性勾选/取消选中（取消选中后保留课程记录并暂不参与 CGPA 模拟与目标反算，随时可重新勾选）
- **通过制（Pass/Fail）课程完整适配** — 自动识别 `Industrial Training and Practicum`、`MPU4.1 Community Service` 等只区分通过/不通过、不计绩点的课程（并支持行内手动切换）；模拟中提供「通过 P / 不通过」开关，目标反算、场景分析与毕业 CGPA 上限均自动剔除通过制学分
- **二月小学期通识学分池 & 提前修/延修 & 转专业等效抵扣** — 二月小学期支持 5/6/7 分多门真实课程跨学期拉通核减与拆分模拟；自动标注提前修/延修进度并智能安排延修目标学期防误报过期；支持异代码课程等效抵扣与转学分重修
- **智能对账与防过期冲突** — 打开未来规划或导入新成绩时，自动识别已出成绩、过期学期及手写简称（如 `SE` / `ARM` / `Thesis`）的残留课程，提供可勾选一键清理与撤销，同时保护进行中的重修/延修规划不被误删
- **毕业区间预测 & 多学期作用域切换** — 内置 XMUM 荣誉/奖学金快捷目标预设（3.0 / 3.5 / 3.7）与毕业 CGPA 上限预测；支持行内调整目标学期与难度，自由切换全部规划或任意单学期模拟
- **四种规划场景**
  - **冲刺目标** — 全部新课程拿 A
  - **均衡目标** — A / A- / B+ 循环分布
  - **保持现有 CGPA** — 计算维持当前 CGPA 不下滑所需的新课平均绩点（可展开查看示例分配）
  - **达到目标 CGPA** — 计算达成 `targetCGPA` 所需的新课平均绩点（可展开查看示例分配；不可达成时给出明确提示）
- **实时成绩模拟器** — 为每门课调整预期绩点，实时显示完成当前规划范围后的 CGPA 与变化量（▲/▼），支持「全部重置为 4.0 / 3.0」快捷操作
- **重修与新课分流** — 重修课不增加分母，按 `max(原, 新)` 替换原绩点贡献；新课正常累加

## Tech Stack

| Layer | Tech |
|---|---|
| Frontend | React 19, TypeScript, Vite 7, Tailwind CSS 4, Zustand 5, React Router 7 |
| Backend | Express 4, TypeScript, Cheerio, Tesseract.js, Axios |
| Monorepo | npm workspaces + concurrently |

## Getting Started

### Prerequisites

- Node.js >= 18
- npm >= 9

### Install

```bash
git clone https://github.com/VonLan233/CGPA_Calculator.git
cd CGPA_Calculator
npm run install:all
```

### Development

```bash
npm run dev
```

同时启动前端 (`http://localhost:5173`) 和后端 (`http://localhost:3001`)。

也可以分别启动：

```bash
npm run dev:client   # 仅前端
npm run dev:server   # 仅后端
```

### Build

```bash
npm run build
```

产物分别输出到 `client/dist/` 和 `server/dist/`。

## Project Structure

```
CGPA_Calculator/
├── client/                     # React 前端
│   └── src/
│       ├── components/         # 通用组件 (CGPADisplay, GradeTable, GradeSelector, Header)
│       ├── features/           # 功能模块
│       │   └── grade-entry/    # 成绩录入 (WebImport, ImageUpload, ManualEntry)
│       ├── pages/              # 页面 (GradeEntry, RetakePlanning, FuturePlanning)
│       ├── store/              # Zustand 状态管理
│       ├── types/              # TypeScript 类型定义
│       └── utils/              # CGPA 计算逻辑
├── server/                     # Express 后端
│   └── src/
│       ├── routes/             # API 路由
│       ├── services/           # 核心服务
│       │   ├── scrapingService.ts         # 教务系统爬虫（成绩 + 本学期课程）
│       │   ├── ocrService.ts              # 图片/PDF OCR
│       │   ├── retakePlanningService.ts   # 重修规划算法
│       │   └── futurePlanningService.ts   # 未来规划算法
│       └── shared/             # 前后端共享类型与工具
├── shared/                     # 顶层共享层（与 client/server 内副本同源）
└── package.json                # 根级脚本
```

## API Endpoints

| Method | Path | Description |
|---|---|---|
| POST | `/api/v1/scrape/sync` | 单次登录教务系统，联合同步历史成绩与本学期已选课程 |
| POST | `/api/v1/scrape/grades` | 登录教务系统并抓取成绩（单学期或全部） |
| POST | `/api/v1/scrape/current-semester` | 登录教务系统并抓取本学期已选课程（含当前学期号提取） |
| POST | `/api/v1/study-plan/parse-file` | 上传文件解析 Study Plan（PDF / DOC / DOCX / XLSX / CSV / JSON / 图片） |
| POST | `/api/v1/study-plan/parse-text` | 粘贴文本或 JSON 解析 Study Plan |
| POST | `/api/v1/grades/calculate` | 计算 CGPA |
| POST | `/api/v1/ocr/image` | 图片 OCR 识别成绩 |
| POST | `/api/v1/planning/retake` | 获取重修建议 |
| POST | `/api/v1/planning/future` | 未来课程规划（含四种场景） |
| GET | `/api/health` | 健康检查 |

## Grade Scale

厦门大学马来西亚分校 4.0 绩点制（无 A+）：

| Grade | GP | Grade | GP | Grade | GP |
|---|---|---|---|---|---|
| A | 4.0 | B+ | 3.3 | C+ | 2.3 |
| A- | 3.7 | B  | 3.0 | C  | 2.0 |
|   |     | B- | 2.7 | C- | 1.7 |
|   |     | D+ | 1.3 | D  | 1.0 |
|   |     | D- | 0.7 | F  | 0   |

爬虫与 OCR 在解析阶段会防御性地把识别到的 `A+` 归一化为 `A`，避免门户或图片识别偶发返回 A+ 导致流程中断。

## Privacy

- 用户凭据仅用于单次请求，**不会被存储或记录**
- 所有数据保存在浏览器本地 (localStorage)，不上传至任何第三方服务器
- 后端仅作为代理转发请求至教务系统，不持久化任何用户数据

## License

[MIT](LICENSE)
