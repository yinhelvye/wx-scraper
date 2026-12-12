# 访问码管理

管理员在 `/admin/access-codes` 登录。网页使用 `ACCESS_CODE_ADMIN_PASSWORD`，服务端只保留随机会话摘要，七天到期，退出会撤销当前会话。脚本可单独配置 `ACCESS_CODE_ADMIN_SECRET`，通过 `x-admin-secret` 传递。两种密钥独立，均无默认值。

- 创建使用 `POST /api/access-code/create`。可指定自定义码、正整数额度、永久模式、禁用状态和一项渠道收件人授权。留空时自动生成随机码。请妥善保存创建结果。
- 仅管理员能通过 `GET /api/access-code/list` 按游标查看可分发的码与使用情况。集合扫描期间新增或删除的码可能要重新扫描才能看到。
- `PATCH /api/access-code/manage` 在 JSON 请求体提供 code、generation 和要改变的 isPermanent 或 disabled。删除用同一路径的 DELETE，并带上 code 和 generation，避免误改重建的同名码。
- 访问码本身是持有者凭证。避免通过链接、查询参数、公开日志或工单正文分发。发现泄漏时立即禁用或删除，另行发码。
