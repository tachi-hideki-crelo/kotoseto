import {
  createContext,
  type PropsWithChildren,
  useContext,
  useMemo,
} from "react";
import { type StyleSheet, useColorScheme } from "react-native";

// Keep these colors aligned with apps/web/src/index.css.
export const lightColors = {
  background: "#f7f8ff",
  foreground: "#293252",
  card: "#ffffff",
  muted: "#f0f2fa",
  mutedForeground: "#636e88",
  primary: "#725bd4",
  primaryForeground: "#ffffff",
  mentionForeground: "#075bc8",
  mentionBackground: "#e3efff",
  secondary: "#f1edfc",
  secondaryForeground: "#59499a",
  accent: "#ece7ff",
  border: "#e5e8f4",
  input: "#d6dced",
  destructive: "#b84057",
  sidebar: "#f2efff",
  sky: "#edf5ff",
  peach: "#fff0e9",
  mint: "#e8f7f1",
  lemon: "#fff8df",
  success: "#297b65",
  faded: "#949db4",
  today: "#d8c8ff",
};
export type AppColors = typeof lightColors;
export const darkColors: AppColors = {
  background: "#1b1e2c",
  foreground: "#edf0ff",
  card: "#252a3c",
  muted: "#30364d",
  mutedForeground: "#b3bedb",
  primary: "#b4a1ff",
  primaryForeground: "#261d43",
  mentionForeground: "#8bc3ff",
  mentionBackground: "#1c3657",
  secondary: "#353047",
  secondaryForeground: "#ddd4ff",
  accent: "#3b3455",
  border: "#3a415a",
  input: "#515b79",
  destructive: "#f6a1ae",
  sidebar: "#27253b",
  sky: "#2b3952",
  peach: "#42343b",
  mint: "#283f3a",
  lemon: "#413c2e",
  success: "#8cd9c2",
  faded: "#73809d",
  today: "#6b559e",
};
const ThemeContext = createContext(lightColors);

export function AppThemeProvider({
  children,
  mode,
}: PropsWithChildren<{ mode?: "light" | "dark" | "system" }>) {
  const system = useColorScheme();
  return (
    <ThemeContext
      value={
        (mode === "system" || !mode ? system : mode) === "dark"
          ? darkColors
          : lightColors
      }
    >
      {children}
    </ThemeContext>
  );
}
export function useAppColors() {
  return useContext(ThemeContext);
}
type NamedStyles = Parameters<typeof StyleSheet.create>[0];

export function useThemedStyles<T extends NamedStyles>(
  factory: (colors: AppColors) => T,
) {
  const colors = useAppColors();
  const styles = useMemo(() => factory(colors), [colors, factory]);
  return { colors, styles };
}
