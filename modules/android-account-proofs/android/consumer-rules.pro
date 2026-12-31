# Retain the Bouncy Castle lightweight ML-DSA-65 classes referenced by
# BouncyCastleMlDsa65Backend and probed dynamically in release builds.
-keep class org.bouncycastle.crypto.params.MLDSAParameters { *; }
-keep class org.bouncycastle.crypto.params.MLDSAPrivateKeyParameters { *; }
-keep class org.bouncycastle.crypto.params.MLDSAPublicKeyParameters { *; }
-keep class org.bouncycastle.crypto.params.ParametersWithContext { *; }
-keep class org.bouncycastle.crypto.params.ParametersWithRandom { *; }
-keep class org.bouncycastle.crypto.signers.MLDSASigner { *; }
-keep class org.bouncycastle.crypto.signers.mldsa.** { *; }

# Suppress R8 missing-class warnings for unused optional JCA/JDK desktop
# classes bundled inside bcprov-jdk18on.
-dontwarn org.bouncycastle.jcajce.**
-dontwarn org.bouncycastle.jce.**
-dontwarn org.bouncycastle.x509.**
-dontwarn javax.naming.**
