# MySQL Workbench（macOS）

在 macOS「隐私与安全性 → 辅助功能」中允许 JumpServer，然后在客户端的数据库插件设置里启用 MySQL Workbench 并确认应用路径。若 Workbench 已经在运行且无法代填，退出 Workbench 后从 JumpServer 重新连接。

支持 MySQL 和 MariaDB。Workbench 会保留连接条目，插件通过连接提示框填写密码。经典版 Workbench 8.0 连接 MySQL 8.4 或 MariaDB 时，登录后可能出现版本兼容性提示。插件会把选择留给你。点击「Continue Anyway」可进入 SQL 编辑器，无需重新发起连接。

Workbench 26.x 首次询问是否保存本次连接密码时，插件默认选 **No**：继续连接，但不保存 JumpServer 临时凭据。如果希望自动选 **Yes**，可在本机终端执行：

```sh
defaults write com.jumpserver.client WorkbenchSaveJumpServerPasswords -bool true
```

下次从 JumpServer 拉起 Workbench 时生效。要恢复默认行为，将 `true` 改为 `false`。选 Yes 会将凭据保存到 Workbench 使用的凭据存储中，不会延长令牌有效期；恢复默认不会删除已经保存的凭据。插件不会选择 **Never**，也不会处理其他连接的提示或更改 Workbench 的全局设置。

| 实测版本 | 代填登录结果 |
| --- | --- |
| 26.10.0 | MySQL 登录成功 |
| Community 8.0.42、8.0.44、8.0.46、8.0.47 | MySQL 8.0.46、8.4.9 登录成功（Apple Silicon，macOS 27.2） |
