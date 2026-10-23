import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { KeyboardAvoidingView } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppUpdateNotice } from "../components/AppUpdateNotice";
import { AppThemeProvider, darkColors, useAppColors } from "../lib/theme";
import { useWorkspace, WorkspaceProvider } from "../lib/workspace";

// Keep the home screen under a deep-linked screen (a widget task or calendar day),
// so going back from it returns to the home instead of leaving the app.
export const unstable_settings = { anchor: "index" };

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
        behavior="padding"
        enabled={Boolean(userId) && !authInvalid}
      >
        <AppUpdateNotice />
        <Stack screenOptions={{ headerShown: false }} />
      </KeyboardAvoidingView>
    </>
  );
}
