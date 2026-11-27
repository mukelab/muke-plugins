# MUKE 独立插件

每个 `plugins/<id>/` 是独立 Cargo 工程，前后端同目录，不依赖 MUKE 源码。

- [GitHub 项目关注](plugins/github-watch)：跟踪分支、Release 或 Tag，调用 MUKE 模型服务分析提交变化。

安装：MUKE 后台「插件 → 安装插件」，填写本仓库地址或本地绝对路径，扫描后选择插件。

开发：进入插件目录执行 `cargo test --locked`、`cargo build --release --locked`；提交 `Cargo.lock`。新增插件使用新的目录和 ID。
