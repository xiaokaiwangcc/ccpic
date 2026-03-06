# 图片卡通化

上传一张照片，AI 自动转换为吉卜力风格卡通画，一键保存。

## 功能

- 上传 JPG / PNG / HEIC 图片
- AI 生成卡通插画（豆包 SeedDream）
- 原图 vs 卡通画对比预览
- 一键下载结果

## 环境要求

- **Node.js** >= 18

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

填写 `ARK_API_KEY`（从[火山引擎控制台](https://console.volcengine.com/ark)获取）。

### 3. 启动

```bash
npm start
```

浏览器打开 `http://localhost:3000`，上传图片即可。

## Docker 部署

确保已配置 `.env`（参考上方「配置环境变量」），然后执行：

```bash
docker compose up -d --build
```

服务监听 3000 端口，访问 `http://localhost:3000`。

## 项目结构

```
ccpic/
├── server.js          # 后端（Express + 豆包 API）
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── .env.example
└── package.json
```

## 许可证

MIT
