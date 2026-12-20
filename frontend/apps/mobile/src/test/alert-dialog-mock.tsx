/**
 * PAD-963: an `@/components/ui/alert-dialog` stand-in for unit tests that need the dialog's CONTENT
 * (title, body, buttons) and its open/close behaviour: children render only while open, and
 * `AlertDialogCancel` closes it, as the real @rn-primitives dialog does. Use with
 * `vi.mock("@/components/ui/alert-dialog", () => import("@/test/alert-dialog-mock"))`.
 */
import { createContext, createElement, useContext, type ReactNode } from "react";
import { Pressable, View } from "react-native";

const Ctx = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({
  open: false,
  onOpenChange: () => undefined,
});

type P = { children?: ReactNode; testID?: string };
const pass = ({ children, testID }: P) => createElement(View, { testID }, children);

export function AlertDialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children?: ReactNode }) {
  return createElement(Ctx.Provider, { value: { open, onOpenChange } }, children);
}
export function AlertDialogContent({ children, testID, portalHost }: P & { portalHost?: string }) {
  // A caller's own testID wins, as on the real content; the default keeps the older tests' lookup. The portal host
  // is kept on the view so a test can check where the dialog would draw.
  return useContext(Ctx).open ? createElement(View, { testID: testID ?? "alert-dialog-content", portalHost } as never, children) : null;
}
export const AlertDialogHeader = pass;
export const AlertDialogFooter = pass;
export const AlertDialogTitle = pass;
export const AlertDialogDescription = pass;
export function AlertDialogCancel({ children, testID }: P) {
  const { onOpenChange } = useContext(Ctx);
  return createElement(Pressable, { testID, onPress: () => onOpenChange(false) }, children);
}
export function AlertDialogAction({ children, testID, onPress }: P & { onPress?: () => void }) {
  return createElement(Pressable, { testID, onPress }, children);
}
