import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppUpdateNotice } from "../components/AppUpdateNotice";
import { AppThemeProvider, darkColors, useAppColors } from "../lib/theme";
import { useWorkspace, WorkspaceProvider } from "../lib/workspace";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <WorkspaceProvider>
        <WorkspaceTheme />
      </WorkspaceProvider>
    </SafeAreaProvider>
  );
}

function WorkspaceTheme() {
  const { data } = useWorkspace();
  return (
    <AppThemeProvider mode={data?.layout.theme ?? "system"}>
      <ThemedRoutes />
    </AppThemeProvider>
  );
}
function ThemedRoutes() {
  const colors = useAppColors();
  return (
    <>
      <StatusBar style={colors === darkColors ? "light" : "dark"} />
      <AppUpdateNotice />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}
