import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { WorkspaceProvider } from "../lib/workspace";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <WorkspaceProvider>
        <StatusBar style="auto" />
        <Stack screenOptions={{ headerShown: false }} />
      </WorkspaceProvider>
    </SafeAreaProvider>
  );
}
