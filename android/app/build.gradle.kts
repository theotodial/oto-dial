import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("io.github.takahirom.roborazzi")
}

// The headless call engine (JsSIP) is built from frontend/engine by ../build-apk.sh into assets/engine.
val engineAsset = file("src/main/assets/engine/index.html")
tasks.matching { it.name == "preBuild" }.configureEach {
    doFirst {
        if (!engineAsset.exists()) throw GradleException("Call engine missing: run `npx vite build --config vite.engine.config.js` in frontend/ (or ./build-apk.sh)")
    }
}

// FCM activates automatically once Oto drops google-services.json into android/app/.
val hasGoogleServices = file("google-services.json").exists()
if (hasGoogleServices) {
    apply(plugin = "com.google.gms.google-services")
}

// Release signing: keystore lives OUTSIDE git. Path + passwords come from keystore.properties
// (android/keystore.properties, git-ignored) or OTODIAL_KEYSTORE_* env vars.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun ks(key: String, env: String): String? = keystoreProps.getProperty(key) ?: System.getenv(env)

android {
    namespace = "com.otodial.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.otodial.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 11
        versionName = "1.5.1"
        buildConfigField("String", "API_ORIGIN", "\"https://otodial.com\"")
        buildConfigField("boolean", "HAS_FCM", hasGoogleServices.toString())
    }

    signingConfigs {
        val storePath = ks("storeFile", "OTODIAL_KEYSTORE_FILE")
        if (storePath != null && file(storePath).exists()) {
            create("release") {
                storeFile = file(storePath)
                storePassword = ks("storePassword", "OTODIAL_KEYSTORE_PASSWORD")
                keyAlias = ks("keyAlias", "OTODIAL_KEY_ALIAS") ?: "otodial"
                keyPassword = ks("keyPassword", "OTODIAL_KEY_PASSWORD") ?: storePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
        debug {
            applicationIdSuffix = ""
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions {
        unitTests.all {
            it.inputs.property("otodialScreensDir", System.getenv("OTODIAL_SCREENS_DIR") ?: "")
            it.inputs.property("otodialAuditSize", System.getenv("OTODIAL_AUDIT_SIZE") ?: "")
        }
        unitTests.isIncludeAndroidResources = true
        unitTests.isReturnDefaultValues = true
    }
}

roborazzi {
    outputDir.set(file(System.getenv("OTODIAL_SCREENS_DIR") ?: "build/screens"))
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("io.coil-kt:coil-compose:2.7.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("androidx.browser:browser:1.8.0")
    // v1.3: photo prep (EXIF rotation), live-selfie KYC camera + on-device face tracking (Play services ML Kit, model not bundled)
    implementation("androidx.exifinterface:exifinterface:1.3.7")
    implementation("androidx.camera:camera-camera2:1.4.1")
    implementation("androidx.camera:camera-lifecycle:1.4.1")
    implementation("androidx.camera:camera-view:1.4.1")
    implementation("com.google.android.gms:play-services-mlkit-face-detection:17.1.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.test:core-ktx:1.6.1")
    testImplementation("androidx.test.ext:junit-ktx:1.2.1")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.39.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.39.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-junit-rule:1.39.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
