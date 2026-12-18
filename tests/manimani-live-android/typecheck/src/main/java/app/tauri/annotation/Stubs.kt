package app.tauri.annotation
annotation class Command
annotation class PermissionCallback
annotation class Permission(val strings: Array<String> = [], val alias: String = "")
annotation class TauriPlugin(val permissions: Array<Permission> = [])
