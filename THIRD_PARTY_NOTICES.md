# 第三者のソフトウェア・素材について

ルートのLICENSEは、sapisapioが権利を有する本プロジェクトのソースコードに適用します。第三者の著作権表示、LICENSE、NOTICE、COPYING等を上書き・削除するものではありません。

## npm依存関係

本プロジェクトはExpress、ws、mqtt（MIT License）、sharp、Electron、electron-builder、concurrentlyおよび各推移的依存関係を利用します。

これらにはそれぞれのライセンスが適用されます。同梱または再配布する場合は、実際に含まれる各パッケージのバージョンとライセンス文書に従い、必要な表示と文書を保持してください。本プロジェクトのISC Licenseによって、依存パッケージを一括して再ライセンスするものではありません。

## vanilla-colorful

お絵かきの「色の編集」で、vanilla-colorful 0.7.2（Copyright (c) 2020 Serhii Kulykov、MIT License）の必要なファイルだけを `public/js/vendor/vanilla-colorful-0.7.2/` に同梱しています。ライセンス文は同じフォルダの `LICENSE.txt` です。

## FFmpeg

配布物（ZIP）には、FFmpeg の実行ファイル（ffmpeg・ffprobe・ffplay）を同梱しません。動画スタンプの大きさの読み取り・サムネイル・音量の計測は、Electron（Chromium）の動画・音声の部品で行います。Electron に含まれる `ffmpeg.dll` は Chromium の一部で、そのライセンスは同梱の `LICENSES.chromium.html` に記載されています。

開発用のフォルダ `ffmpeg-bin/`（リポジトリ内）は、サーバーだけを動かすときやテストの予備としてのみ使います。FFmpeg、ffprobe、ffplayおよび関連ライブラリはFFmpegプロジェクト等の著作物で、本プロジェクトのISC Licenseの対象ではありません。再配布する場合は、そのビルドに対応したライセンス、著作権表示、対応ソースコードの提供等の条件に従ってください。

公式情報: https://ffmpeg.org/legal.html
公式ソース: https://ffmpeg.org/download.html

## 画像・音声・動画・フォント

スタンプ、プロフィール画像、アバター、着信音、アイコン、フォント等には、別の権利者が存在する場合があります。素材ごとのライセンスまたは権利者の許諾が優先され、本ソースの公開によって第三者素材の自由な再利用・再配布を許可するものではありません。

利用者が後から登録する素材についても、元の権利関係は変わりません。

- 源暎エムゴ v2 Black（`public/fonts/GenEiMGothic2-Black.ttf`、無改変）：o_tamon 氏（https://okoneya.jp/font/）。SIL Open Font License 1.1。全文は `public/fonts/GenEiMGothic2-OFL.txt`。テロップ・配信コメント・自由テロップの標準のフォントとして使用。
- タイマーのチャイム（`public/sounds/gadget-chime.mp3`）とアラーム（`public/sounds/alerm.mp3`）：効果音ラボ（https://soundeffect-lab.info/）。

Font Awesome等、外部から読み込む素材・ライブラリはそれぞれの提供条件に従います。YouTube、Discord等の外部サービスにも、それぞれの利用条件が適用されます。

## QRコード生成

スマホ確認用URLのQRコード生成に qrcode 1.5.4（MIT License、https://github.com/soldair/node-qrcode）を利用します。QRコードはPC内で生成し、外部の生成サービスへURLを送信しません。ライセンス本文は配布物内の node_modules/qrcode/license に含まれます。
