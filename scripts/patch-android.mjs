import fs from 'node:fs'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'

const rootDir = process.cwd()
const androidDir = path.join(rootDir, 'android')
const appMainDir = path.join(androidDir, 'app', 'src', 'main')

if (!fs.existsSync(appMainDir)) {
  console.error('未找到 android 工程目录，请先运行: npx cap add android')
  process.exit(1)
}

function patchManifest() {
  const manifestPath = path.join(appMainDir, 'AndroidManifest.xml')
  let xml = fs.readFileSync(manifestPath, 'utf-8')
  const additions = [
    '<uses-permission android:name="android.permission.CAMERA" />',
    '<uses-permission android:name="android.permission.FLASHLIGHT" />',
    '<uses-feature android:name="android.hardware.camera" android:required="false" />',
    '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
  ]
  const missing = additions.filter((line) => !xml.includes(line))
  if (missing.length > 0) {
    xml = xml.replace('<application', `${missing.map((l) => `    ${l}`).join('\n')}\n\n    <application`)
    fs.writeFileSync(manifestPath, xml, 'utf-8')
    console.log('Patched AndroidManifest.xml with CAMERA / FLASHLIGHT permissions')
  }
}

function patchFilePaths() {
  const xmlDir = path.join(appMainDir, 'res', 'xml')
  fs.mkdirSync(xmlDir, { recursive: true })
  const filePathsPath = path.join(xmlDir, 'file_paths.xml')
  const cacheEntry = '    <cache-path name="shared_files" path="." />'
  if (!fs.existsSync(filePathsPath)) {
    const content = `<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n${cacheEntry}\n</paths>\n`
    fs.writeFileSync(filePathsPath, content, 'utf-8')
    console.log('Created res/xml/file_paths.xml')
    return
  }
  let xml = fs.readFileSync(filePathsPath, 'utf-8')
  if (!xml.includes('shared_files')) {
    xml = xml.replace('</paths>', `${cacheEntry}\n</paths>`)
    fs.writeFileSync(filePathsPath, xml, 'utf-8')
    console.log('Patched res/xml/file_paths.xml with shared_files cache-path')
  }
}

function patchStrings() {
  const stringsPath = path.join(appMainDir, 'res', 'values', 'strings.xml')
  if (!fs.existsSync(stringsPath)) return
  let xml = fs.readFileSync(stringsPath, 'utf-8')
  xml = xml
    .replace(/<string name="app_name">[^<]*<\/string>/, '<string name="app_name">花小阅</string>')
    .replace(
      /<string name="title_activity_main">[^<]*<\/string>/,
      '<string name="title_activity_main">花小阅</string>',
    )
  fs.writeFileSync(stringsPath, xml, 'utf-8')
  console.log('Patched res/values/strings.xml app_name=花小阅')
}

function patchIcons() {
  const iconSvgPath = path.join(rootDir, 'public', 'icon.svg')
  if (!fs.existsSync(iconSvgPath)) return
  const svg = fs.readFileSync(iconSvgPath, 'utf-8')
  const densities = [
    { dir: 'mipmap-mdpi', launcher: 48, fg: 108 },
    { dir: 'mipmap-hdpi', launcher: 72, fg: 162 },
    { dir: 'mipmap-xhdpi', launcher: 96, fg: 216 },
    { dir: 'mipmap-xxhdpi', launcher: 144, fg: 324 },
    { dir: 'mipmap-xxxhdpi', launcher: 192, fg: 432 },
  ]
  for (const d of densities) {
    const outDir = path.join(appMainDir, 'res', d.dir)
    if (!fs.existsSync(outDir)) continue
    const launcherPng = new Resvg(svg, { fitTo: { mode: 'width', value: d.launcher } }).render().asPng()
    fs.writeFileSync(path.join(outDir, 'ic_launcher.png'), launcherPng)
    fs.writeFileSync(path.join(outDir, 'ic_launcher_round.png'), launcherPng)

    const fgPng = new Resvg(svg, { fitTo: { mode: 'width', value: d.fg } }).render().asPng()
    fs.writeFileSync(path.join(outDir, 'ic_launcher_foreground.png'), fgPng)
  }

  const bgPath = path.join(appMainDir, 'res', 'values', 'ic_launcher_background.xml')
  if (fs.existsSync(bgPath)) {
    let bgXml = fs.readFileSync(bgPath, 'utf-8')
    bgXml = bgXml.replace(
      /<color name="ic_launcher_background">[^<]*<\/color>/,
      '<color name="ic_launcher_background">#2563EB</color>',
    )
    fs.writeFileSync(bgPath, bgXml, 'utf-8')
  }
  console.log('Generated Android launcher icons from public/icon.svg')
}

function writeMainActivity() {
  const pkgDir = path.join(appMainDir, 'java', 'com', 'quickomr', 'app')
  fs.mkdirSync(pkgDir, { recursive: true })
  const mainActivityPath = path.join(pkgDir, 'MainActivity.java')
  const javaCode = `package com.quickomr.app;

import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        tts = new TextToSpeech(this, status -> {
            if (status == TextToSpeech.SUCCESS) {
                int res = tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    res = tts.setLanguage(Locale.CHINA);
                }
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts.setLanguage(Locale.getDefault());
                }
                tts.setSpeechRate(1.05f);
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {}

                    @Override
                    public void onDone(String utteranceId) {
                        notifyTtsDone();
                    }

                    @Override
                    public void onError(String utteranceId) {
                        notifyTtsDone();
                    }
                });
                ttsReady = true;
            }
        });

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.addJavascriptInterface(new AndroidNativeBridge(), "AndroidNative");
        }
    }

    private void notifyTtsDone() {
        runOnUiThread(() -> {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                webView.evaluateJavascript("window.__onAndroidTtsDone && window.__onAndroidTtsDone()", null);
            }
        });
    }

    @Override
    public void onDestroy() {
        if (tts != null) {
            tts.stop();
            tts.shutdown();
            tts = null;
        }
        super.onDestroy();
    }

    private class AndroidNativeBridge {
        @JavascriptInterface
        public void speak(String text) {
            if (!ttsReady || tts == null || text == null || text.trim().isEmpty()) {
                notifyTtsDone();
                return;
            }
            Bundle params = new Bundle();
            String id = "omr_" + System.currentTimeMillis();
            int rc = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, id);
            if (rc != TextToSpeech.SUCCESS) {
                notifyTtsDone();
            }
        }

        @JavascriptInterface
        public void stopSpeak() {
            if (tts != null) {
                tts.stop();
            }
        }

        @JavascriptInterface
        public boolean shareFile(String base64, String filename, String mimeType) {
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                File dir = new File(getCacheDir(), "shared");
                if (!dir.exists() && !dir.mkdirs()) {
                    return false;
                }
                String safeName = (filename == null || filename.trim().isEmpty())
                        ? "export.bin"
                        : filename.replaceAll("[\\\\\\\\/:*?\\"<>|]", "_");
                File outFile = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }

                Uri uri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        outFile
                );
                String safeMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "*/*";
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType(safeMime);
                intent.putExtra(Intent.EXTRA_STREAM, uri);
                intent.putExtra(Intent.EXTRA_SUBJECT, safeName);
                intent.setClipData(ClipData.newRawUri(safeName, uri));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                runOnUiThread(() -> startActivity(Intent.createChooser(intent, "分享或保存文件")));
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }
}
`
  fs.writeFileSync(mainActivityPath, javaCode, 'utf-8')
  console.log('Wrote MainActivity.java with native TTS & FileProvider Share bridge')
}

patchManifest()
patchFilePaths()
patchStrings()
patchIcons()
writeMainActivity()
