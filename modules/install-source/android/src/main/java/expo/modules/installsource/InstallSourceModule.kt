package expo.modules.installsource

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class InstallSourceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WitnessWorkInstallSource")

    // Routing hint only. The installer can change when another store updates us.
    Function("installer") {
      val context = requireNotNull(appContext.reactContext)
      val manager = context.packageManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        manager.getInstallSourceInfo(context.packageName).installingPackageName
      } else {
        @Suppress("DEPRECATION")
        manager.getInstallerPackageName(context.packageName)
      }
    }
  }
}
