# Goose 引擎补丁 0006 — Auto（放手）模式仍尊重 NeverAllow

- 目标文件：`crates/goose/src/permission/permission_inspector.rs`
- 应用时间：2026-11-30
- 生效方式：编译期改动，必须重编 `goose.exe`。

## 问题

上游 `GooseMode::Auto` 直接返回 `InspectionAction::Allow`，**完全绕过**用户权限表：

- 设置页/审批卡写入的 `NeverAllow` 在 auto 下形同虚设；
- 产品上无法表达“整体放手，但这几个工具永远禁止”。

## 改法

Auto 分支先查一次用户权限，只拦截 `NeverAllow`，其余保持放行：

```rust
let action = match goose_mode {
    // Crane: Auto still honours an explicit NeverAllow entry so the
    // permission UI can be used as a hard block even in hands-off mode.
    GooseMode::Auto => match permission_manager.get_user_permission(tool_name) {
        Some(PermissionLevel::NeverAllow) => InspectionAction::Deny,
        _ => InspectionAction::Allow,
    },
    GooseMode::Approve | GooseMode::SmartApprove => {
        // 上游逻辑不变
    }
};
```

理由文案沿用既有 `InspectionAction::Deny => "User permission denies this tool"`，
不需要额外分支。

## 测试

在 `permission_inspector.rs` 的 tests 模块新增（`test_inspect_action` 的参数顺序是
`(mode, smart_approved, smart_approve_cache, expected)`，不要塞进 user_permission 槽位）：

```rust
#[tokio::test]
async fn auto_mode_honours_never_allow() {
    let (action, _) = inspect_tool(
        GooseMode::Auto,
        false,
        Some(PermissionLevel::NeverAllow),
        None,
    )
    .await;
    assert_eq!(action, InspectionAction::Deny);
}
```

## 重放步骤

1. 应用 0001–0005。
2. 按上文改 `permission_inspector.rs`，加测试用例。
3. `cargo test -p goose permission::permission_inspector`。
4. 重编 release 并替换 `crane-engine.exe`。

## 行为影响

- auto 模式下，未配置的工具仍全部放行（与上游一致）；
- 只有被显式标记 `NeverAllow` 的工具会被拒绝，审批卡里的“永不允许”从此在任何模式下都生效。
