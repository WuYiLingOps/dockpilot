import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { firstLine } from "./format";
import { setThemeMode, syncThemeFromSettings } from "./theme";
import { syncLangFromSettings, t } from "./i18n";
import type { AppSettings, ConnectionProfile } from "../types/settings";

/** 与后端 AppSettings::default() 对应，仅作 query 初始化占位（真实值以后端为准） */
export const DEFAULT_SETTINGS: AppSettings = {
  theme: "system",
  language: "system",
  docker_socket: "",
  connections: [
    {
      id: "local",
      name: "本地",
      kind: "local",
      socket_path: "",
      host: "",
      cert_path: "",
      key_path: "",
      key_id: "",
  identity_id: "",
      remote_socket: "",
      auth: "",
      secret_backend: "",
    },
  ],
  ssh_keys: [],
  ssh_identities: [],
  active_connection_id: "local",
  containers_refresh_secs: 10,
  images_refresh_secs: 20,
  logs_default_tail: 1000,
  logs_timestamps: false,
  terminal_shell: "bash",
  terminal_font_size: 12.5,
  terminal_scrollback: 1000,
  notifications_enabled: true,
  containers_default_view: "list",
  compose_default_view: "list",
  images_default_view: "list",
  auto_check_updates: true,
  sync_credentials: true,
  close_action: "minimize",
  debug_logging: false,
  log_retention_days: 14,
  registries: [],
  compose_projects: [],
  compose_scan_dirs: [],
};

/** 当前活跃连接配置（列表异常时回落默认本地连接） */
export function activeConnection(settings: AppSettings | undefined): ConnectionProfile {
  const fallback = DEFAULT_SETTINGS.connections[0];
  if (!settings) return fallback;
  return (
    settings.connections.find((c) => c.id === settings.active_connection_id) ??
    settings.connections.find((c) => c.kind === "local") ??
    fallback
  );
}

/**
 * 持久化默认名的展示映射：后端 sanitize 会把「本地」「未命名连接」等固定
 * 默认值写进 settings.json（存量数据不迁移），展示时按当前语言转换。
 * 用户自定义名称原样返回。
 */
export function displayConnName(name: string): string {
  if (name === "本地") return t("conn.defaultLocal");
  if (name === "未命名连接") return t("conn.unnamed");
  return name;
}

/** 同上：仓库凭据的默认名（「未命名仓库」由后端 sanitize 生成） */
export function displayRegistryName(name: string): string {
  if (name === "未命名仓库") return t("registry.unnamed");
  return name;
}

export function useSettings() {
  return useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
    staleTime: Infinity,
  });
}

/** 整包提交保存（乐观更新，失败回滚） */
export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (next: AppSettings) => api.setSettings(next),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: ["settings"] });
      const prev = qc.getQueryData<AppSettings>(["settings"]);
      qc.setQueryData<AppSettings>(["settings"], next);
      return { prev };
    },
    onError: (e, _next, ctx) => {
      toast.error(t("settings.saveFailed", { err: String(e) }));
      if (ctx?.prev) qc.setQueryData(["settings"], ctx.prev);
    },
    onSuccess: (saved) => qc.setQueryData(["settings"], saved),
  });
}

/** 切换活跃连接：成功后全量失效缓存（新连接的数据域完全不同） */
export function useSwitchConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.switchConnection(id),
    onSuccess: (p) => {
      void qc.invalidateQueries();
      toast.success(t("conn.switchedTo", { name: displayConnName(p.name) }));
    },
    onError: (e) => toast.error(firstLine(String(e))),
  });
}

/** 设置加载后同步主题 + 一次性迁移旧版 localStorage 偏好 */
export function useSettingsThemeSync() {
  const { data } = useSettings();
  useEffect(() => {
    if (!data) return;
    let legacy: string | null = null;
    try {
      legacy = localStorage.getItem("dockpilot.theme");
    } catch {
      // localStorage 不可用时直接跟随设置
    }
    // 旧版本把主题存在 localStorage 且值是明确主题时，迁移进设置文件（仅一次）
    if ((legacy === "light" || legacy === "dark") && data.theme === "system") {
      setThemeMode(legacy);
      return;
    }
    syncThemeFromSettings(data.theme);
  }, [data]);
}

/** 设置加载后同步界面语言（内存 + 首帧缓存 + 后端上报），与 useSettingsThemeSync 对称 */
export function useSettingsLangSync() {
  const { data } = useSettings();
  useEffect(() => {
    if (!data) return;
    syncLangFromSettings(data.language);
  }, [data]);
}
