# 参与维护

欢迎提 Issue 报问题或建议。想改代码：

1. Fork 仓库，新建分支修改。
2. 提交前运行（需要 Node.js 22 及以上和 PowerShell）：

   ```powershell
   npm ci --ignore-scripts
   npm run format
   npm test
   .\scripts\verify-structure.ps1
   ```

3. 发 Pull Request，说明改了什么、怎么验证的。动到录音功能的，请实际录一段试听。

新增文件要加进 `.gitignore` 白名单，否则不会被提交。不要上传录音样本和个人资料。更多约定见[维护说明](docs/MAINTAINING.md)。
