# あと一滴 — ATO ITTEKI (`itteki`)

縁ギリギリまで水が注がれたクリスタルグラスに対し、コイン・角砂糖・氷・圧縮スポンジ・洗剤の一滴を投下し、**「表面張力の限界ドーム（メニスカス）が決壊する寸前のスリル」** と **「もう1枚いくか、ここで精算（SIP & BANK）するかの欲の駆け引き」** を味わう決定論的3Dプッシュ・ユア・ラック（チキンレース）ゲーム。

## アーキテクチャ特徴

- **120Hz 決定論的物理コア (`src/core/`)**: Three.js / DOM 非依存の純粋 TypeScript 実装。64×64 減衰2次元浅水波ソルバー (`RippleField`)、360度（72分割）リム負荷・決壊判定、0.6秒寸止めスロー演出 (`BRINK_SLOWMO`)、シード固定乱数 (`Prng`)、入力リプレイ検証ハッシュ (`ReplayRecorder`) を搭載。
- **WebGL 2.0 カスタムメニスカスシェーダー (`src/render/`)**: リム高密度同心円メッシュ、水中屈折＆RGB色収差、コースティクス、レッドゾーン心拍リム脈動（75〜150 BPM）、洗剤投入時の薄膜干渉（虹色イリデッセンス）をリアルタイム描画。
- **Rapier3D 水中剛体スタッキング (`src/physics/SubmergedBodies.ts`)**: `@dimforge/rapier3d-compat` を遅延ロードし、着水後のコイン沈降・底面積み重なりを再現しつつ、ワールド破棄なしの `< 200ms` 即リトライを実現。
- **プロシージャル音響 (`src/audio/SoundEngine.ts`)**: Web Audio API による充填率連動ピッチシフト着水音、レッドゾーン `-18dB` 環境音ダッキング＋心音パルス、五音音階クリスタルチャイム。
- **3ゲームモード & 3秒決壊スローリプレイ (`src/ui/`)**: `STANDARD RUN`（全3ラウンド）、`DAILY GLASS`（日替わり世界共通シード）、`2P PASS & PLAY DUEL`（2人交互対戦）、直前3.0秒のリングバッファ決壊スローリプレイ＆スコア画像／動画出力に対応。

## セットアップ・コマンド

```bash
npm install
npm run dev        # 開発サーバー起動 (http://localhost:5173)
npm test           # Vitest 決定論的物理＆受け入れ基準テスト実行
npm run typecheck  # TypeScript Strict 型チェック
npm run build      # 本番ビルド生成
```
