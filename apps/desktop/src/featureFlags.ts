// 产品开关：已开发但暂不对外提供的能力。
//
// 关闭只是「收口」，不是删除：Rust crate（crates/hx-module）、模块页组件、
// hx 二进制、i18n 词条全部保留，改回 true 即可原样恢复。
//
// modules（模块系统）关闭后的行为：
// - 侧栏不再出现「模块」入口，/modules 路由不注册；
// - 启动时不再把 hx-mcp-bridge 注册成引擎里的 hx-modules 扩展；
// - 历史版本留下的 hx-modules 扩展条目会被清掉（否则引擎会继续拉起它）；
// - 模块相关 IPC 不注册，预加载层的 window.electron.modules 不再有处理方。
export const MODULES_ENABLED = false;
