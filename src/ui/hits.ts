import type { Rect } from '../term/frame.js';
import type { Action } from '../state/keymap.js';
import type { View } from '../state/model.js';

export type HitAction =
  | { kind: 'tab'; view: View }
  | { kind: 'tab-shift'; dir: -1 | 1 }
  | { kind: 'chat-tab'; chatId: string }
  | { kind: 'chat-tab-close'; chatId: string; label: 'Close tab' }
  | { kind: 'chat-tab-shift'; dir: -1 | 1 }
  | { kind: 'bot'; agentId: string }
  | { kind: 'bots-area' }
  | { kind: 'header-model' }
  | { kind: 'header-compact' }
  | { kind: 'header-chats' }
  | { kind: 'header-new-chat' }
  | { kind: 'header-main-chat' }
  | { kind: 'header-tasks' }
  | { kind: 'header-approvals' }
  | { kind: 'task-strip' }
  | { kind: 'chat-body' }
  | { kind: 'chat-input' }
  | { kind: 'panel-row'; idx: number; key: string; immediate?: boolean }
  | { kind: 'footer-hint'; action: Action }
  | { kind: 'overlay-backdrop' }
  | { kind: 'overlay-box' }
  | { kind: 'overlay-row'; overlayKind: 'palette' | 'picker' | 'approvals' | 'chats' | 'chat-tasks'; idx: number; immediate?: boolean }
  | { kind: 'overlay-confirm'; choice: 'yes' | 'no' | 'cancel' }
  | { kind: 'overlay-form-field'; idx: number };

export interface HitRegion {
  rect: Rect;
  action: HitAction;
  z: number;
}

export const HIT_Z = {
  container: 0,
  control: 10,
  overlayBackdrop: 100,
  overlayBox: 110,
  overlayControl: 120,
} as const;

/** Per-frame hit-target registry populated during rendering so mouse clicks always match layout. */
export class HitCollector {
  readonly regions: HitRegion[] = [];

  add(rect: Rect, action: HitAction, z: number = HIT_Z.control) {
    if (rect.w <= 0 || rect.h <= 0) return;
    this.regions.push({ rect, action, z });
  }

  /** Return the topmost hit region containing (x, y), breaking z ties by latest emitted. */
  hitTest(x: number, y: number): HitRegion | null {
    let best: HitRegion | null = null;
    for (let i = 0; i < this.regions.length; i++) {
      const r = this.regions[i];
      if (x >= r.rect.x && x < r.rect.x + r.rect.w && y >= r.rect.y && y < r.rect.y + r.rect.h) {
        if (!best || r.z >= best.z) best = r;
      }
    }
    return best;
  }
}
