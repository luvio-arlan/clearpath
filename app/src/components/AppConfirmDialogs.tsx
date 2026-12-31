import type React from "react";
import { ConfirmModal } from "./AnimatedModal";
import type { NavKey, WorkspaceMode } from "../lib/workspace";

export interface LeaveTarget {
  page: NavKey;
  mode?: WorkspaceMode;
}

interface AppConfirmDialogsProps {
  leaveFor: LeaveTarget | null;
  pendingDeleteNode: { id: string; name: string } | null;
  onConfirmLeave: () => void;
  onCloseLeave: () => void;
  onConfirmDelete: () => void;
  onCloseDelete: () => void;
}

/** 主窗口的两处二次确认：放弃未保存配置与移除 VPS 节点。 */
export const AppConfirmDialogs: React.FC<AppConfirmDialogsProps> = ({
  leaveFor,
  pendingDeleteNode,
  onConfirmLeave,
  onCloseLeave,
  onConfirmDelete,
  onCloseDelete,
}) => (
  <>
    <ConfirmModal
      open={leaveFor !== null}
      title="放弃未保存的配置？"
      message="前往其他页面会丢失这次修改。取消后可以返回代理配置继续编辑。"
      confirmLabel="放弃并离开"
      danger
      onConfirm={onConfirmLeave}
      onClose={onCloseLeave}
    />
    <ConfirmModal
      open={Boolean(pendingDeleteNode)}
      title="移除节点"
      message={pendingDeleteNode ? `确定移除节点「${pendingDeleteNode.name}」并清理本地凭据？` : ""}
      confirmLabel="移除节点"
      danger
      onConfirm={onConfirmDelete}
      onClose={onCloseDelete}
    />
  </>
);
