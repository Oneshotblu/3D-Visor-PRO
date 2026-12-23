plugins {
    id("com.android.application")
}

// Versione: quella di app/package.json (1.3.26 -> versionCode 10326)
val pkgText = file("../../package.json").readText()
val appVersion = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(pkgText)!!.groupValues[1]
val v = appVersion.split(".").map { it.toIntOrNull() ?: 0 }
val appVersionCode = v[0] * 10000 + v.getOrElse(1) { 0 } * 100 + v.getOrElse(2) { 0 }

android {
    namespace = "com.visor3d.pro.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.visor3d.pro.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // chiave di debug: l'APK si installa a mano, senza Play Store
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }
}
