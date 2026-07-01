# Quotation Generator

内部算价 / 技术范围底稿的结构化仓库。每个 project 一个 folder，project 里每个功能模块一个 JSON 文件，用统一 schema 描述 **summary / background / models / tables**（外加 quotation 用的 features / 天数 / 价格）。

## 目录结构

```
quotation generator/
├── _schema/
│   └── module.schema.json        # 单个 module 的 JSON Schema（格式定义，可复用）
├── <project-name>/               # 一个 project = 一个 folder
│   ├── project.json              # project 级：day rate、risk buffer、总价、另计项目、假设
│   └── modules/
│       ├── 01-xxx.json           # 一个 module = 一个文件，须符合 _schema/module.schema.json
│       ├── 02-xxx.json
│       └── ...
└── loan-management-system/       # 已填好的示例 project（来自 loan system 报价底稿）
```

## Module JSON 字段

由 `_schema/module.schema.json`（JSON Schema draft-07）定义。核心字段：

| 字段 | 说明 |
|------|------|
| `module_id` | 模块编号，例 `M1`，project 内唯一 |
| `name` | 模块名称 |
| `summary` | 一句话概括这个模块做什么 |
| `background` | 背景 / 为什么需要 / 前提假设 |
| `platform` | 技术层：Web / Backend / Mobile / Infra |
| `estimated_days` / `price_rm` | 模块估算人天与报价（= 各 feature 之和） |
| `features[]` | 功能明细（对应报价表 1.1、1.2…）：no / name / description / platform / est_days / price_rm |
| `models[]` | 领域模型（业务对象）：name / description / fields[] / relations[] |
| `tables[]` | 数据库表：name / description / columns[]（name / type / constraints / description） |

`summary / background / models / tables` 为必填。

## 新增一个 project

1. 建 folder：`quotation generator/<project-name>/`
2. 建 `project.json`（参考 `loan-management-system/project.json`）
3. 建 `modules/`，每个模块一个 JSON，按 `_schema/module.schema.json` 填写
4. 报价规则：`feature.price_rm = est_days × day_rate`；`module.price_rm = Σ feature.price_rm`；`subtotal → + risk_buffer → total`

## 校验

用任意 JSON Schema 工具对 module 文件校验，例：

```bash
# 需先安装 ajv-cli: npm i -g ajv-cli
ajv validate -s "_schema/module.schema.json" -d "loan-management-system/modules/*.json"
```
