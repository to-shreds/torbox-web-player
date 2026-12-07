# APK Shelf

A small native Android / Fire TV utility: put ordinary APK files in a GitHub folder, open APK Shelf on the TV, and select a file to download and install it.

## Using the app

1. Install **[APK Shelf 1.1.2](https://raw.githubusercontent.com/to-shreds/apks/main/APK-Shelf-1.1.2.apk)** on Fire TV. It installs over versions 1.0.0 through 1.1.1 using the same signing certificate.
2. Open APK Shelf. It defaults to **[to-shreds/apks](https://github.com/to-shreds/apks)**, using its default branch and repository root.
3. For smaller apps, upload a normal `.apk` to that repository's root using **Add file → Upload files** (GitHub website limit: 25 MiB).
4. For larger apps, open **[Releases](https://github.com/to-shreds/apks/releases)**, choose an existing release such as **Apk library → Edit**, and attach the `.apk` file as a release asset. You can also publish a new release. GitHub supports release assets up to 2 GiB each.
5. On the Fire TV, select **Refresh**, select the desired file from the combined list, and confirm Android's **Install** prompt.

Each row identifies a **Repository file** or **Release: [release name]**. All published, non-draft releases in the configured repository are searched; the branch/folder setting applies only to normal repository files. You do **not** need to rebuild APK Shelf every time you upload another APK, whether it was uploaded normally or as a release asset.

The first time, allow APK Shelf under **Settings > My Fire TV > Developer Options > Install unknown apps**. The app has an **Allow installs** button to help. Some Fire OS versions use different wording or open the main settings screen instead. If Developer Options is hidden, open **About**, highlight the device name, and press Select seven times. Older devices use a global **Apps from Unknown Sources** setting.

The default repository is **public**. Only upload software you have the right to redistribute publicly. No GitHub token is needed for its APKs or release assets.

## Version 1.1.2: compatible apps and clear installation status

Apps and Archive exclude known incompatible APKs by default. A separate Incompatible tab lists those APKs, including old versions, and explains their device, Android API, or processor incompatibility. Unindexed APKs remain discoverable with unknown status. Apps uses the latest compatible non-physically-archived build per product and defaults to sorting updates first, installed apps next, and uninstalled apps afterward. Bold color-coded states explicitly identify update availability, installed/current, installed/newer, not installed, signature conflict, separately installed product builds, and unknown status. Installed and available versions are displayed together. The Updates count and optional install flow still require matching Android package and signer.

## Version 1.1.1: app catalog and updates

Apps lists the newest indexed release of each product. Updates lists compatible newer APKs for installed packages. Archive shows virtual per-product folders with older releases, including already archived files in the default distribution repository. Each row shows actual APK version and publication date, installation status and compatibility; select it for release details and actions. Search, sorting, sequential user-confirmed updates, and optional notification checks are provided. APK Shelf is included in its own catalog. Check on launch, refresh on returning after 15 minutes or every 30 minutes while open, and request a roughly six-hour periodic background job. The OS controls actual scheduling; Android 13+ notifications require permission. Later dismisses the update offer without forcing installation.

The default repository automatically generates a checksum-keyed package index from actual signed APK metadata. Unindexed files remain visible and are never grouped based on a guessed version. Root publication dates use Git commit history, release dates use GitHub release/asset publication metadata, and release details use the publication commit message or release notes. Known legacy package variants have explicit product mappings; grouping does not establish Android update compatibility. Different package IDs are separate installations and different signing certificates cannot update an installed app.

For custom sources, the same index format can be provided as `apk-shelf-catalog.json` in the selected folder. Without it, regular repository/Release downloads remain available, with dates when GitHub provides them; grouping and installed-version detection require indexed metadata. Never move files simply to organize new versions.

## A different folder

Open **Folder settings** and enter:

| Setting | Value |
| --- | --- |
| Repository | `owner/repository`, or the root `https://github.com/owner/repository` URL |
| Branch or tag | A branch, tag, or commit; leave blank for the repository's default branch |
| Folder | A relative folder path such as `apks`; leave blank for the root |
| GitHub token | Optional; needed for a private repository |

Version 1.0.1 also moves the original 1.0.0 default folder to `to-shreds/apks` when upgrading an existing installation. A separately configured source is preserved.

Branch and folder are separate to support branch names containing slashes. APKs directly in the selected folder are listed alongside APK assets from that repository's published Releases, sorted alphabetically. Subfolders are not searched. Settings are saved on the device.

For a private repository, use a fine-grained personal access token restricted to that repository with **Contents: read**. The token is encrypted with Android Keystore, never embedded in the app or source, and sent only to `api.github.com`; release asset downloads request the authenticated GitHub API asset endpoint. Private release-asset behavior has not been tested on a private live repository. Private tokens require Android API 23 or later, which includes Fire OS 6 and later. Public repositories work on Fire OS 5.

Version 1.0.3 removes the previous tagline and simplifies on-screen list/detail and status text. It does not change the download or installer logic.

## Installed apps manager (version 1.0.4)

Choose **Installed apps** on APK Shelf's main screen to browse the apps actually installed on this Fire TV, including system packages. Use the remote or search box to filter by **name or Android package ID**. The filter cycles through **All**, **User**, **System**, **Disabled**, **Favorites** and **Hidden**. The count and available internal storage are displayed.

Select an app to:

- **Launch** it, if it has an accessible launcher activity.
- Open **App info / system settings**. Fire OS may offer an Uninstall or Disable control, depending on the selected package and OS restrictions.
- **Uninstall** a non-system app through Android's standard confirmation screen, when allowed. The active APK Shelf instance cannot uninstall itself from this screen.
- Add/remove a **Favorite**, which can be found through the Favorites filter.
- **Hide in Shelf only** or restore through the Hidden filter. **This has no effect on Amazon's Fire TV home screen.** Amazon removed the home-screen hide control in a 2025 update.
- For system packages, display **ADB disable and restore commands** to run from a separate authorized ADB client (for example, Termux on a phone on the same Wi-Fi). APK Shelf **does not run these commands**, and intentionally declines to generate disable commands for obvious core/persistent packages. Fire OS may refuse to disable additional protected system apps.

Example commands for a non-core package you've confirmed you want to disable from a separate ADB host:

```sh
adb connect FIRE_TV_IP:5555
adb shell pm disable-user --user 0 PACKAGE_NAME
adb shell pm enable --user 0 PACKAGE_NAME
```

The last command restores the package. You must supply the actual Fire TV IP and actual package name displayed in the inventory. **Never bulk-disable unreviewed system packages**, particularly launcher, Settings, remote input, software update or networking components. Disabling one app can affect other features. Version 1.0.4 does not grant root/device-owner privileges or bypass Amazon's restrictions on self-ADB connections. It requests Android's `QUERY_ALL_PACKAGES` visibility permission solely to display the local installed-app inventory; no installed-app list is transmitted to a server.

## Controls and behavior

- Up/down selects a file; Select downloads it and opens the installer.
- The Menu key refreshes the list.
- Back cancels an active request/download, or exits when idle.
- Downloads stop safely if the app leaves the screen. Select the file again to restart.
- A completed download is retained for installation after granting permission or returning from Settings. At most one completed download is kept.
- Uploading another version and selecting Refresh updates the list. New files do not require a new APK Shelf build.
- The installer still decides whether an APK is compatible and whether its signature/version can update an already installed app. The utility never installs silently or uninstalls anything.

## Limits

Ordinary standalone `.apk` files are supported. Split packages (`.apks`, `.xapk`), Git LFS pointers and other installers are not supported. For regular repository files GitHub's website upload limit is 25 MiB and its repository blob limit is about 100 MB. **GitHub Release APK assets may be up to 2 GiB each.** Only assets with a published GitHub SHA-256 digest are shown, so every Release download has a verifiable checksum.

APK Shelf checks the expected byte count, Git SHA-1 blob digest for repository files or SHA-256 for Release assets, ZIP/APK manifest, and Android's APK preflight before opening the native installer. Large installs require enough free internal storage for both the APK download and installation. Release assets are downloaded from GitHub's approved HTTPS hosts; any GitHub access token is sent only to `api.github.com`, not to redirect destinations.

The app loads Release metadata for the configured repository as well as the selected repository folder. It limits Releases pagination to 500 releases and 1,000 assets per release and warns when that limit is reached. Private Release downloads have been unit-tested but not tested against a real private GitHub repository. New files are discovered on refresh and app launch. Version 1.1.1 also refreshes periodically while open and optionally schedules periodic background metadata checks. Public unauthenticated API use normally has a limit of 60 requests per hour per IP.

This is for Android-based Fire OS devices, including the Fire TV Stick 4K Plus. Vega OS devices cannot run Android APKs. No Google Play Services, browser component, account server, analytics, advertising SDK, background service, or broad storage permission is used.

## Build and maintenance

Package: `app.apkshelf.firetv`. Version: `1.1.2` / code `8`. Minimum Android API: 22. Target/compile API: 35. Native Java with platform widgets and networking; no external application runtime dependencies.

See [tools/README.md](tools/README.md) for the direct JDK/Android SDK build, [docs/VERIFICATION-1.0.4.md](docs/VERIFICATION-1.0.4.md) for installed-app inventory verification and Fire TV limitations (earlier records remain in [VERIFICATION-1.0.1.md](docs/VERIFICATION-1.0.1.md) and [VERIFICATION.md](docs/VERIFICATION.md)), and [HANDOFF.md](HANDOFF.md) for continuation state. The release signing key is backed up separately in the private project records; it is deliberately excluded from this source archive. Preserve that key and package name for future updates.

## Official references

- [Amazon Fire OS versions and devices](https://developer.amazon.com/docs/fire-tv/fire-os-overview.html)
- [GitHub folder listings and limits](https://docs.github.com/en/rest/repos/contents)
- [GitHub Git blob downloads](https://docs.github.com/en/rest/git/blobs)
- [GitHub file size limits](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)
- [GitHub API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
- [Android package installation permission](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls())
- [Android content-provider URI grants](https://developer.android.com/guide/topics/manifest/provider-element)
