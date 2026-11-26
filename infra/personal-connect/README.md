# 部署个人版 L3code Connect

登录入口为 `https://relay.l1angzai.xyz`。Cloudflare Access 向指定邮箱发送一次性验证码。登录后可查看自己登记的电脑。D1 只保存电脑名称和隧道域名，配对凭据与设备会话由各自的 L3code 主机管理。

## 配置登录

1. 在 Cloudflare Zero Trust 中启用 **One-time PIN** 登录方式。
2. 创建自托管 Access 应用，覆盖 `relay.l1angzai.xyz` 整个域名。添加 **Allow → Emails** 规则，只填写自己的邮箱。
3. 记录应用的 **Application Audience (AUD)** 和团队域名。团队域名用 `https://<team>.cloudflareaccess.com` 格式，末尾不带斜线。

## 部署设备列表

在 `infra/personal-connect` 下运行以下命令。部署前，在 Cloudflare DNS 检查 `relay.l1angzai.xyz` 是否已有记录。Worker 自定义域名会为这个子域名创建记录。根域名和 VPS 使用的记录继续指向原服务。

```sh
wrangler d1 create l3code-personal-connect
cp wrangler.jsonc wrangler.local.jsonc
```

把返回的 D1 ID 填入 `wrangler.local.jsonc`。在同一个文件的 `vars` 里填写 `ACCESS_ISSUER`、设备列表应用的 `ACCESS_AUDIENCE` 和 `OWNER_EMAIL`。本地配置文件已被 Git 忽略。

```sh
wrangler d1 migrations apply DB --remote --config wrangler.local.jsonc
wrangler deploy --config wrangler.local.jsonc
```

## 接入一台电脑

1. 从此分支构建 L3code Web 和服务端。源码运行时先执行 `vp run --filter @t3tools/web build`，让服务端可以提供 `/pair` 页面。个人版入口独立于上游 T3 Connect，构建时可以留空上游的 Relay 和 Clerk 配置。
2. 选一个未使用的子域名，例如 `home.l1angzai.xyz`。在 Cloudflare Tunnel 创建命名隧道，按面板指引安装 `cloudflared`，将此子域名指向 `http://127.0.0.1:3773`。每台主机可使用自己的子域名和隧道。
3. 为 `home.l1angzai.xyz/api/l3code/connect` 创建自托管 Access 应用，使用相同的邮箱规则。Access 应用的路径只填写 `/api/l3code/connect`。其他 API 和 WebSocket 继续使用 L3code 自己的设备会话，供桌面端和手机端连接。
4. 在主机上为 L3code 服务进程配置这些环境变量，重启后生效。`L3CODE_HOST_ACCESS_AUDIENCE` 使用此主机 Access 应用的 AUD。

```sh
export L3CODE_ACCESS_ISSUER='https://<team>.cloudflareaccess.com'
export L3CODE_HOST_ACCESS_AUDIENCE='<host-access-aud>'
export L3CODE_OWNER_EMAIL='<owner-email>'
export L3CODE_PUBLIC_ORIGIN='https://home.l1angzai.xyz'
node apps/server/src/bin.ts --host 127.0.0.1 --port 3773 --no-browser --base-dir "$HOME/.l3code-connect"
```

5. 打开登录入口，登记主机的名称和子域名。点击主机后生成配对链接。浏览器可直接打开，桌面端可使用应用链接，手机端可把 HTTPS 链接粘贴到「添加环境」的后端地址栏。

## 手机上登录后自动连接

更新 Worker、Mac 后端和手机 App 后，在 L3code 的「添加环境」中选择「登录 L3code Connect」。用电脑端登记设备时使用的邮箱登录。如果只登记了一台电脑，App 会自动连接并保存设备会话，无需选择电脑或传递配对码。现有的扫码和手动配对仍可使用。

- `relay.l1angzai.xyz` 的 Access 应用需要覆盖 `/mobile`；主机继续保护 `/api/l3code/connect`。
- 两个 Access 应用应属于同一个 Cloudflare Zero Trust 团队，并允许该邮箱使用 One-time PIN。启用共享登录会话，避免浏览器在切换到主机时再次要求验证码。
- Mac 和隧道必须在线。用移动数据打开 Mac 上的项目，确认外网可用。

## 验收与撤销

- 在无痕窗口访问入口和主机的 `/api/l3code/connect`，两处都应先要求通过 Access 登录。随后完成一次配对，确认客户端能访问主机。
- 配对链接有效期为五分钟，使用一次后即失效。客户端配对后持有独立的 L3code 会话。
- 从设备列表移除主机只会删除登记。要断开已配对的客户端，在该主机的「共享与访问」中撤销相应客户端会话。要停用新配对，移除主机的 `L3CODE_*` 配置并重启服务。
