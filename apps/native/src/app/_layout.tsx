import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { KeyboardAvoidingView, Platform } from "react-native";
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
  const { userId, authInvalid } = useWorkspace();
  return (
    <>
      <StatusBar style={colors === darkColors ? "light" : "dark"} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        enabled={Platform.OS === "ios" && Boolean(userId) && !authInvalid}
      >
        <AppUpdateNotice />
        <Stack screenOptions={{ headerShown: false }} />
      </KeyboardAvoidingView>
    </>
  );
}
