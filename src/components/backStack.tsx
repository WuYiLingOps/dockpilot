/**
 * Android 返回键导航栈（P2-2）：与 MobileShell 解耦的独立模块，避免
 * ui.tsx（Modal）↔ MobileShell 的循环依赖。
 *
 * BackStackProvider 应包住 Android 分支的全部内容（Shell + 各全屏弹窗）：
 * 弹窗与 Shell 是兄弟节点，若 Provider 只在 Shell 内部，兄弟弹窗拿到的
 * 是默认空实现，注册的返回 handler 不入栈，返回键会误判"栈空"直接退出。
 *
 * 消费方式：任意层 UI（弹窗/详情页）经 useBackHandler 压入自己的关闭
 * 逻辑；系统返回键 → androidPlatform dispatch `dockpilot-back` → Provider
 * 弹出栈顶 handler 执行；栈空时 dispatch `dockpilot-exit-request` 回
 * androidPlatform 显式 exit(0)。
 */
import { createContext, useCallback, useContext, useEffect, useState } from "react";

export type BackEntry = { id: number; handler: () => void };

export const NavStackContext = createContext<{
  pushBack: (handler: () => void) => () => void;
  popBack: () => void;
  stackDepth: number;
}>({ pushBack: () => () => {}, popBack: () => {}, stackDepth: 0 });

/** 压入返回处理器：组件卸载时自动弹出（返回注销函数）；
 *  active=false 时挂起（如弹窗关闭期间），不占用栈 */
export function useBackHandler(handler: () => void, active = true): void {
  const { pushBack } = useContext(NavStackContext);
  useEffect(() => {
    if (!active) return;
    return pushBack(handler);
    // handler 由调用方保证稳定（或经 ref 转发）；变更时重挂
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushBack, active]);
}

/** 返回栈宿主：监听 dockpilot-back，逐级弹栈，栈空请求退出。
 *  覆盖 scope 决定事件处理的组件树范围（App 的 Android 分支根部） */
export function BackStackProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = useState<BackEntry[]>([]);

  const pushBack = useCallback((handler: () => void) => {
    const id = Date.now() + Math.random();
    setStack((s) => [...s, { id, handler }]);
    return () => setStack((s) => s.filter((e) => e.id !== id));
  }, []);
  const popBack = useCallback(() => {
    setStack((s) => {
      const last = s[s.length - 1];
      if (last) {
        // 栈顶处理器负责自己的状态收尾；弹出后由下一层接管
        setTimeout(() => last.handler(), 0);
        return s.slice(0, -1);
      }
      return s;
    });
  }, []);

  useEffect(() => {
    const onAndroidBack = () => {
      if (stack.length > 0) {
        popBack();
        return;
      }
      // 栈空：无拦截层，请求退出应用（androidPlatform 兜底 exit）
      window.dispatchEvent(new CustomEvent("dockpilot-exit-request"));
    };
    window.addEventListener("dockpilot-back", onAndroidBack);
    return () => window.removeEventListener("dockpilot-back", onAndroidBack);
  }, [stack.length, popBack]);

  return (
    <NavStackContext.Provider
      value={{ pushBack, popBack, stackDepth: stack.length }}
    >
      {children}
    </NavStackContext.Provider>
  );
}
