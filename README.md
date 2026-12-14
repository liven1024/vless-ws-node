# vless-ws-node

Node 网页应用，部署在 Railway 免费试用上。

- `GET /` 返回 `ok`
- `GET /health` 返回 `ok`
- `GET /ws` VLESS over WebSocket，UUID 由环境变量 `UUID` 控制
- `GET /sub` 返回 base64 编码的订阅，包含两个节点

环境变量：

- `PORT` Railway 注入，本地默认 8080
- `UUID` VLESS 用户 ID，默认 ce040891-350d-4555-ab52-52a1cb074d1e
- `US_DOMAIN` 美国加利福尼亚机房的公开域名
- `SG_DOMAIN` 新加坡机房的公开域名

订阅格式示例：

```
vless://UUID@域名:443?encryption=none&security=tls&sni=域名&type=ws&host=域名&path=%2Fws#美国-加利福尼亚
vless://UUID@域名:443?encryption=none&security=tls&sni=域名&type=ws&host=域名&path=%2Fws#新加坡
```

部署：Railway 从本仓库部署两个服务，区域分别选 US West（加利福尼亚，us-west2）和 Southeast Asia（新加坡，asia-southeast1-eqsg3a），各生成公开域名，目标端口 8080。
