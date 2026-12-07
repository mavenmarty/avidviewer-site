<!-- {"title": "Homestead", "order": 20, "summary": "A cleaner home screen for Fire TV: no ad rows, Amazon's extra apps switched off, all from the remote.", "for": "Fire TV", "benefit": "Home opens a plain app list with Avid Viewer in it instead of Amazon's ad rows, and Amazon's background apps stop competing with Avid Viewer for memory."} -->

[Homestead](https://github.com/Sarg338/Homestead) is a free, open-source home screen for Fire TV, made by a separate project. It replaces Amazon's home screen with a plain list of your apps, without the ad rows, and can switch off Amazon's extra apps and tracking. Everything is done with the remote; no computer is needed.

## With Avid Viewer

- **Straight to Avid Viewer.** Press **Home** and you get a plain list of your apps, Avid Viewer included, instead of rows of Amazon ads and suggestions.
- **More memory for video.** Fire TV Sticks have about 1–2 GB of memory, and Amazon's own apps keep running in the background. Switching them off leaves more for Avid Viewer, which helps the guide, the preview and playback run smoothly, and makes it less likely that Fire TV closes Avid Viewer to free memory.
- **Fewer interruptions.** No autoplaying previews on the home screen, and fewer Amazon apps waking up while you watch.

## Before you start

- **A VPN prompt, for the TV only.** During setup Homestead asks to start a VPN. It routes only one private address range so it can talk to the TV's own debugging service; your internet traffic isn't touched, and the tunnel closes when setup ends.
- **Nothing is deleted.** Switching off Amazon apps can be undone from the same screen, and uninstalling Homestead brings Amazon's home screen back.
- **It checks GitHub for updates** and installs one only when you choose to.
- **One permission is broad:** reading the system log, which makes the Home button work reliably. You can take it back later (see the end).

## Set it up (about 10 minutes)

1. **Developer options and Downloader.** If you installed Avid Viewer with the Downloader app, this is already done. Otherwise follow *Preparing your device* in the [user guide](/guide/): Developer options on, **ADB debugging** on, Downloader installed and allowed to install apps.
2. **Download Homestead.** In Downloader, enter `github.com/Sarg338/Homestead/releases/latest/download/homestead.apk` and install it.
3. **Start setup.** Open Homestead and follow its setup. Accept Android's VPN prompt (press **Down** to reach **OK**).
4. **Allow the connection.** When the TV asks to allow USB/ADB debugging, check the fingerprint matches the one Homestead shows, tick **Always allow from this computer**, and choose **OK**.
5. **Let it finish.** Homestead sets up its Home button by itself. If it doesn't, run setup again from Homestead's **Settings**.
6. **Debloat (optional).** In Homestead's **Settings › Debloat**, the buttons at the top switch off Amazon's extra apps in one go. Leave alone anything marked with a caution badge, such as Amazon's own launcher, unless you know you want it off.
7. **Try it.** Press **Home** on the remote: Homestead opens instead of Amazon's home screen. Avid Viewer is in its app list like any other app.

## After setup

- **ADB debugging.** Leaving it on lets Homestead switch Amazon's apps off again after a restart, but it leaves a door open on your home network. If you turn it off, some apps may come back after a restart or a Fire TV update.
- **After a Fire TV update**, if Home opens Amazon's screen again, run Homestead's setup again.
- **Take back the log permission (optional)** from a computer with ADB: `adb shell pm revoke com.homestead.launcher android.permission.READ_LOGS`. Home then briefly shows Amazon's screen first.
- **Questions about Homestead** go to its GitHub page. Problems with Avid Viewer go to [Support](/support/).
