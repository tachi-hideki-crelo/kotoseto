import { Platform, StyleSheet, Text, View } from "react-native";

export type MenuIconName =
  | "calendar"
  | "friends"
  | "settings"
  | "profile"
  | "theme"
  | "completed"
  | "recurring"
  | "notifications"
  | "widgets"
  | "history"
  | "summary"
  | "columns"
  | "help";
export function MenuIcon({
  kind,
  color,
}: {
  kind: MenuIconName;
  color: string;
}) {
  const border = { borderColor: color };
  const fill = { backgroundColor: color };
  return (
    <View
      style={icons.frame}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      {kind === "calendar" ? (
        <>
          <View style={[icons.checkBox, border]} />
          <Text
            style={[
              { color, fontSize: 16, marginTop: 2 },
              // iOS draws the symbol smaller from the top-left; center it in
              // the box there and leave Android as tuned.
              Platform.OS === "ios" && icons.calendarGlyph,
            ]}
          >
            ▦
          </Text>
        </>
      ) : kind === "settings" ? (
        <>
          {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
            <View
              key={angle}
              style={[
                icons.frame,
                icons.absolute,
                { transform: [{ rotate: `${angle}deg` }] },
              ]}
            >
              <View style={[icons.tooth, fill]} />
            </View>
          ))}
          <View style={[icons.gearRing, border]} />
          <View style={[icons.gearCenter, border]} />
        </>
      ) : kind === "profile" || kind === "friends" ? (
        <>
          <View style={[icons.head, border]} />
          <View style={[icons.shoulders, border]} />
          {kind === "friends" && (
            <Text
              style={{
                color,
                fontSize: 16,
                position: "absolute",
                right: -3,
                bottom: 0,
              }}
            >
              +
            </Text>
          )}
        </>
      ) : kind === "theme" ? (
        <View style={[icons.theme, border]}>
          <View style={[icons.themeHalf, fill]} />
        </View>
      ) : kind === "completed" ? (
        <>
          <View style={[icons.checkBox, border]} />
          <View style={[icons.check, border]} />
        </>
      ) : kind === "recurring" ? (
        <Text style={[icons.repeat, { color }]}>↻</Text>
      ) : kind === "notifications" ? (
        <>
          <View style={[icons.bell, border]} />
          <View style={[icons.bellLine, fill]} />
          <View style={[icons.clapper, fill]} />
        </>
      ) : kind === "history" ? (
        <>
          <View style={[icons.archiveLid, border]} />
          <View style={[icons.archive, border]} />
          <View style={[icons.archiveLine, fill]} />
        </>
      ) : kind === "help" ? (
        <>
          <View style={[icons.gearRing, border]} />
          <Text style={[icons.help, { color }]}>?</Text>
        </>
      ) : kind === "columns" ? (
        [0, 1].map((i) => (
          <View key={i} style={[icons.column, border, { left: i ? 15 : 2 }]} />
        ))
      ) : (
        [0, 1, 2, 3].map((i) => (
          <View
            key={i}
            style={[
              icons.square,
              border,
              { top: i < 2 ? 2 : 15, left: i % 2 ? 15 : 2 },
            ]}
          />
        ))
      )}
    </View>
  );
}

const icons = StyleSheet.create({
  frame: { width: 26, height: 26 },
  help: {
    position: "absolute",
    top: 3,
    left: 3,
    width: 20,
    height: 20,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 20,
    textAlign: "center",
  },
  column: {
    position: "absolute",
    top: 3,
    width: 9,
    height: 20,
    borderWidth: 2,
    borderRadius: 2,
  },
  absolute: { position: "absolute" },
  tooth: {
    position: "absolute",
    width: 6,
    height: 5,
    top: 0,
    left: 10,
    borderRadius: 1,
  },
  gearRing: {
    position: "absolute",
    top: 3,
    left: 3,
    width: 20,
    height: 20,
    borderWidth: 2,
    borderRadius: 10,
  },
  gearCenter: {
    position: "absolute",
    top: 9,
    left: 9,
    width: 8,
    height: 8,
    borderWidth: 2,
    borderRadius: 4,
  },
  head: {
    position: "absolute",
    top: 2,
    left: 9,
    width: 9,
    height: 9,
    borderWidth: 2,
    borderRadius: 5,
  },
  shoulders: {
    position: "absolute",
    top: 15,
    left: 4,
    width: 19,
    height: 10,
    borderWidth: 2,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomWidth: 0,
  },
  theme: {
    position: "absolute",
    top: 2,
    left: 2,
    width: 22,
    height: 22,
    borderWidth: 2,
    borderRadius: 11,
    overflow: "hidden",
  },
  themeHalf: { width: 9, height: 18 },
  calendarGlyph: {
    position: "absolute",
    top: 3,
    left: 3,
    width: 21,
    height: 21,
    marginTop: 0,
    lineHeight: 21,
    textAlign: "center",
  },
  checkBox: {
    position: "absolute",
    top: 3,
    left: 3,
    width: 21,
    height: 21,
    borderWidth: 2,
    borderRadius: 7,
  },
  check: {
    position: "absolute",
    top: 6,
    left: 10,
    width: 6,
    height: 12,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    transform: [{ rotate: "45deg" }],
  },
  repeat: {
    position: "absolute",
    top: -8,
    left: -1,
    fontSize: 34,
    lineHeight: 38,
  },
  bell: {
    position: "absolute",
    top: 3,
    left: 6,
    width: 15,
    height: 18,
    borderWidth: 2,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    borderBottomWidth: 0,
  },
  bellLine: {
    position: "absolute",
    top: 20,
    left: 3,
    width: 21,
    height: 2,
    borderRadius: 1,
  },
  clapper: {
    position: "absolute",
    top: 23,
    left: 11,
    width: 5,
    height: 3,
    borderRadius: 2,
  },
  archiveLid: {
    position: "absolute",
    top: 3,
    left: 1,
    width: 24,
    height: 6,
    borderWidth: 2,
    borderRadius: 2,
  },
  archive: {
    position: "absolute",
    top: 9,
    left: 3,
    width: 20,
    height: 13,
    borderWidth: 2,
    borderTopWidth: 0,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
  },
  archiveLine: {
    position: "absolute",
    top: 13,
    left: 10,
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  square: {
    position: "absolute",
    width: 10,
    height: 10,
    borderWidth: 2,
    borderRadius: 3,
  },
});
