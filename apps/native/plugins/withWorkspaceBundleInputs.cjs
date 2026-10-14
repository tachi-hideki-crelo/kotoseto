const { withAppBuildGradle } = require("@expo/config-plugins");

const marker = "// Kotoseto workspace bundle inputs";

// React Native's Gradle bundle task watches the app root by default. Our
// imported workspace packages live outside it and must invalidate that task.
module.exports = function withWorkspaceBundleInputs(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy")
      throw new Error("Kotoseto workspace inputs require a Groovy app build");
    if (!mod.modResults.contents.includes(marker))
      mod.modResults.contents += `
${marker}
tasks.matching { it.name.startsWith("createBundle") && it.name.endsWith("JsAndAssets") }.configureEach {
    inputs.files(fileTree(rootProject.file("../../../packages")) {
        include "**/src/**/*.ts", "**/src/**/*.tsx", "**/package.json"
        exclude "**/node_modules/**"
    })
    outputs.file { new File(jsBundleDir.get().asFile, bundleAssetName.get() + ".verification.json") }
    doLast {
        def bundleFile = new File(jsBundleDir.get().asFile, bundleAssetName.get())
        def mapFile = new File(jsSourceMapsDir.get().asFile, bundleAssetName.get() + ".map")
        def sha256 = { source -> java.security.MessageDigest.getInstance("SHA-256").digest(source.bytes).encodeHex().toString() }
        def receipt = [bundleSha256: sha256(bundleFile), sourceMapSha256: sha256(mapFile)]
        new File(jsBundleDir.get().asFile, bundleAssetName.get() + ".verification.json").text = groovy.json.JsonOutput.toJson(receipt)
    }
}
`;
    return mod;
  });
};
