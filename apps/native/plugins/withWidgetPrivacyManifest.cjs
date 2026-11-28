const fs = require("node:fs");
const path = require("node:path");
const plist = require("@expo/plist").default;
const { withXcodeProject } = require("@expo/config-plugins");
const PbxFile = require(
  require.resolve("xcode/lib/pbxFile", {
    paths: [require.resolve("@expo/config-plugins")],
  }),
);

const target = "ExpoWidgetsTarget";
const file = "PrivacyInfo.xcprivacy";

// Writes the manifest into the extension's folder and adds it to the
// extension's group and Resources phase. Running it again changes nothing.
function addWidgetPrivacyManifest(project, iosRoot, manifest = {}) {
  const targetKey = project.findTargetKey(target);
  const groupKey = project.findPBXGroupKey({ name: target });
  if (!targetKey || !groupKey)
    throw new Error(`The ${target} target must exist before its manifest`);
  const directory = path.join(iosRoot, target);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, file),
    plist.build({
      NSPrivacyAccessedAPITypes: [],
      NSPrivacyCollectedDataTypes: [],
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      ...manifest,
    }),
  );
  // pbxResourcesBuildPhaseObj falls back to the app's phase when the
  // extension has none, so the extension's own phases are checked here.
  const phases = project.pbxNativeTargetSection()[targetKey].buildPhases;
  if (!phases.some((phase) => phase.comment === "Resources"))
    project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", targetKey);
  // addResourceFile and hasFile would find the app's file of the same name,
  // so the reference is added to the extension's group and phase directly.
  const phase = project.pbxResourcesBuildPhaseObj(targetKey);
  if (!phase.files.some((entry) => entry.comment === `${file} in Resources`)) {
    const ref = new PbxFile(file);
    ref.uuid = project.generateUuid();
    ref.fileRef = project.generateUuid();
    ref.target = targetKey;
    ref.group = "Resources";
    project.addToPbxBuildFileSection(ref);
    project.addToPbxResourcesBuildPhase(ref);
    project.addToPbxFileReferenceSection(ref);
    project.addToPbxGroup(ref, groupKey);
  }
}

// `ios.privacyManifests` only reaches the app target. The widget extension
// links expo-widgets, which reads and writes the shared App Group
// UserDefaults, so it gets the same manifest. Listed before expo-widgets in
// app.json: Xcode project mods run in reverse order, so this one then runs
// after the extension target exists.
module.exports = function withWidgetPrivacyManifest(config) {
  return withXcodeProject(config, (mod) => {
    addWidgetPrivacyManifest(
      mod.modResults,
      mod.modRequest.platformProjectRoot,
      config.ios?.privacyManifests,
    );
    return mod;
  });
};
module.exports.addWidgetPrivacyManifest = addWidgetPrivacyManifest;
