'use client';
import { useState, useRef } from 'react';
import Script from 'next/script';
import { useConversationHistory } from './hooks/useConversationHistory';
import { useSpeechRecognition } from './hooks/useSpeechRecognition';
import { CHARACTERS, type CharacterId } from './characters';

export default function Home() {
  const [agentState, setAgentState] = useState('待機中...');
  const [transcript, setTranscript] = useState('');
  const [aiReply, setAiReply] = useState('');
  const [isThinking, setIsThinking] = useState(false);
  // 選択中のキャラクター（設定は app/characters.ts に集約）
  const [characterId, setCharacterId] = useState<CharacterId>('hiyori');
  const character = CHARACTERS[characterId];
  const characterRef = useRef(CHARACTERS.hiyori);
  // 音声の聞き取りは専用フックが担当する（本命はAzure、予備はブラウザ認識）
  const { isRecording, startListening, stopListening } = useSpeechRecognition();
  // 復元した履歴を画面表示に戻す処理（両キャラ共通）
  const applyRestoredHistory = (restored: { role: string; text: string }[]) => {
    const lastUser = [...restored].reverse().find((item) => item.role === 'user');
    const lastModel = [...restored].reverse().find((item) => item.role === 'model');
    if (lastUser) setTranscript(lastUser.text);
    if (lastModel) setAiReply(lastModel.text);
  };
  // 会話履歴は専用フックが保存・復元する（タブを閉じても残る）
  // キャラクターごとに保存先を分けて、それぞれの会話を覚えるようにする
  const hiyoriHistory = useConversationHistory({
    onRestore: (restored) => {
      if (characterRef.current.id === 'hiyori') applyRestoredHistory(restored);
    },
    onClear: () => {
      if (characterRef.current.id === 'hiyori') {
        setTranscript('');
        setAiReply('');
      }
    },
  });
  const harutoHistory = useConversationHistory({
    storageKey: 'haruto-conversation-history-v1',
    onRestore: (restored) => {
      if (characterRef.current.id === 'haruto') applyRestoredHistory(restored);
    },
    onClear: () => {
      if (characterRef.current.id === 'haruto') {
        setTranscript('');
        setAiReply('');
      }
    },
  });
  const { history, setHistory, clearHistory } =
    characterId === 'hiyori' ? hiyoriHistory : harutoHistory;
  const [inputText, setInputText] = useState('');
  const [currentEmotion, setCurrentEmotion] = useState('normal');
  // 履歴ポップアップ（モーダル）の開閉フラグ
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const currentEmotionRef = useRef('normal');
  const prevEmotionRef = useRef('normal');
  const applyEmotionRef = useRef<((model: any) => void) | null>(null);
  const sadMotionUntilRef = useRef(0);
  // タップ反応用: 連続タップの抑制と、直前のセリフの繰り返し回避
  const lastTapAtRef = useRef(0);
  const lastTapIndexRef = useRef(-1);
  const tapEmotionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live2D用のパーツ（キャンバスとモデル操作リモコン）
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modelRef = useRef<any>(null);
  const appRef = useRef<any>(null);
  const resizeRef = useRef<(() => void) | null>(null);
  const loadModelRef = useRef<((id: CharacterId) => Promise<void>) | null>(null);
  // モデル読み込みの世代番号（高速切り替え時の「合体」防止）
  const loadSeqRef = useRef(0);
  // Azure Speech Service で音声合成して再生する処理
  const speakText = async (text: string, emotion: string = 'normal') => {
    try {
      const ttsRes = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, emotion: emotion, character: characterRef.current.id }),
      });

      if (!ttsRes.ok) {
        throw new Error('音声の取得に失敗しました');
      }

      const audioBlob = await ttsRes.blob();
      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);

      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      const audioContext = new AudioContext();
      // ここで強制的にオーディオコンテキストを復帰させる
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }
      const source = audioContext.createMediaElementSource(audio);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(audioContext.destination);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const updateMouth = () => {
        if (audio.paused || audio.ended || !modelRef.current) return;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
        const average = sum / dataArray.length;
        const volume = Math.min(average / 30, 1.0);
        modelRef.current.internalModel.coreModel.setParameterValueById(characterRef.current.mouthOpenId, volume);
        requestAnimationFrame(updateMouth);
      };

      audio.onplay = () => {
        audioContext.resume();
        updateMouth();
      };

      audio.onended = () => {
        if (modelRef.current) {
          modelRef.current.internalModel.coreModel.setParameterValueById(characterRef.current.mouthOpenId, 0);
        }
        URL.revokeObjectURL(audioUrl);
      };

      audio.play();
    } catch (error) {
      console.error('Azure音声エラー:', error);
    }
  };

  //AIのAPI（脳）へメッセージを送る処理
  const askBrain = async (text: string) => {
    if (!text) return;
    setIsThinking(true);
    setAgentState('考え中...');

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history: history, character: characterRef.current.id }),
      });
      const data = await res.json();

      // 「返事」と「感情」を受け取る
      const replyText = data.reply;
      const emotion = data.emotion || 'normal';

      setAiReply(replyText);
      setCurrentEmotion(emotion); // 感情を記憶
      setAgentState(`お返事完了！(感情: ${emotion})`); // わかりやすく画面にも表示

      speakText(replyText, emotion);

      setHistory((prev) => [
        ...prev,
        { role: 'user', text: text },
        { role: 'model', text: replyText },
      ]);

      // live2Dの表情を切り替える関数を呼び出す
      changeExpression(emotion);

    } catch (error) {
      console.error(error);
      setAiReply('うまくお返事できなかったみたい…');
      setAgentState('エラーが発生しました');
    } finally {
      setIsThinking(false);
    }
  };
// 感情に合わせてLive2Dのパラメータを動かす処理
  // 感情の記憶を書き換えるだけにする
  const changeExpression = (emotion: string) => {
    const prevEmotion = currentEmotionRef.current;
    setCurrentEmotion(emotion);       // 画面表示用
    currentEmotionRef.current = emotion; // Live2Dループ用
    // 悲しくなった瞬間に、泣くモーション（手を目にあてて涙があふれる動き）を再生する
    const sadMotion = characterRef.current.sadMotion;
    if (emotion === 'sad' && prevEmotion !== 'sad' && sadMotion) {
      // モーション再生中は涙パラメータを上書きしない（涙が噴き出す動きを活かすため）
      sadMotionUntilRef.current = Date.now() + 4600;
      try {
        modelRef.current?.motion(sadMotion.group, sadMotion.index);
      } catch {
        // モーションが無い環境では表情だけでも反応する
      }
    }
  };
  // キャラクターをタップしたときの反応
  // 会話とは別扱いにする（履歴には入れない）。セリフはキャラ設定の固定文からランダムで、声も出す
  const handleModelTap = () => {
    const TAP_REACTIONS = characterRef.current.tapReactions;
    const now = Date.now();
    if (now - lastTapAtRef.current < 2000) return; // 連続タップは2秒あける
    lastTapAtRef.current = now;

    // 直前と違うセリフを選ぶ
    let index = Math.floor(Math.random() * TAP_REACTIONS.length);
    if (index === lastTapIndexRef.current) {
      index = (index + 1) % TAP_REACTIONS.length;
    }
    lastTapIndexRef.current = index;
    const reaction = TAP_REACTIONS[index];

    setAiReply(reaction.text);
    setAgentState('タップされた！');
    changeExpression(reaction.emotion);

    // モデル側にもTapモーションが用意されているので再生する（失敗しても無視）
    // 泣くモーション等を除いた番号が指定されていれば、その中から選ぶ
    try {
      const indices = characterRef.current.tapMotionIndices;
      if (indices && indices.length > 0) {
        modelRef.current?.motion('Tap', indices[Math.floor(Math.random() * indices.length)]);
      } else {
        modelRef.current?.motion('Tap');
      }
    } catch {
      // モーションが無い環境では表情と声だけでも反応する
    }

    speakText(reaction.text, reaction.emotion);

    // しばらくしたら表情を通常に戻す（その間に会話が始まっていたら戻さない）
    if (tapEmotionTimerRef.current) clearTimeout(tapEmotionTimerRef.current);
    tapEmotionTimerRef.current = setTimeout(() => {
      if (currentEmotionRef.current === reaction.emotion) {
        changeExpression('normal');
        setAgentState('待機中...');
      }
    }, 4000);
  };
  // Live2D読み込み側（初回のみ実行）から最新のタップ処理を呼べるようにrefへ入れておく
  const tapHandlerRef = useRef(handleModelTap);
  tapHandlerRef.current = handleModelTap;
  // テキストメッセージを送信する処理
  const handleTextSubmit = async () => {
    if (!inputText.trim() || isThinking) return;

    const messageToSend = inputText;
    setInputText('');
    setTranscript(messageToSend);

    await askBrain(messageToSend);
  };

  // マイクでの音声認識を開始・停止する処理
  // 聞き取り自体は useSpeechRecognition が担当する（Azure優先、ダメならブラウザ認識）
  const handleTalkButton = () => {
    if (isRecording) {
      stopListening();
      setAgentState('待機中...');
      return;
    }

    setTranscript('');
    setAiReply('');

    startListening({
      onResult: (text) => {
        setTranscript(text);
        askBrain(text);
      },
      onStatus: (status) => setAgentState(status),
      onInterim: (text) => setTranscript(text),
    });
  };

  // 指定キャラクターのモデルを読み込んで画面に出す処理（切り替え時にも使う）
  const loadModel = async (id: CharacterId) => {
    const app = appRef.current;
    if (!app) return;
    const config = CHARACTERS[id];
    // 読み込みの世代番号。高速で切り替えると複数の読み込みが同時に走るので、
    // 「最後に始めた読み込み」以外は、終わっても画面に出さずに捨てる
    const loadSeq = ++loadSeqRef.current;
    const { Live2DModel } = await import('pixi-live2d-display/cubism4');

    // 前のモデルがあれば片付ける
    if (modelRef.current) {
      try {
        app.stage.removeChild(modelRef.current);
        modelRef.current.destroy();
      } catch {
        // 片付けに失敗しても次の読み込みは続ける
      }
      modelRef.current = null;
    }

    const model = await Live2DModel.from(config.modelPath);

    // 読み込んでいる間に別の切り替えが始まっていたら、このモデルはもう古い。
    // 画面に出すと前のキャラと重なって「合体」してしまうので、出さずに片付ける
    if (loadSeq !== loadSeqRef.current) {
      try {
        model.destroy();
      } catch {
        // 片付けに失敗しても表示はしない
      }
      return;
    }

    model.anchor.set(0.5, 0.5);

    const resizeModel = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const isLandscape = w > h;
      if (isLandscape) {
        const scale = (h / 1000) * 0.40 * config.scaleAdjust;
        model.scale.set(scale);
        model.position.set(w / 2, h * (0.75 + (config.yAdjust ?? 0)));
      } else {
        const scale = (w / 1000) * 0.60 * config.scaleAdjust;
        model.scale.set(scale);
        model.position.set(w / 2, h * (0.58 + (config.yAdjust ?? 0)));
      }
    };
    resizeRef.current = resizeModel;
    resizeModel();

    app.stage.addChild(model as any);
    modelRef.current = model;
    // 表情の上書きを、モーション再生後・描画計算直前のタイミングに登録する
    model.internalModel.on('beforeModelUpdate', () => applyEmotionRef.current?.(model));
    // タップ反応: Live2D標準の当たり判定（hit）が使える場合はそちらで拾う
    try {
      (model as any).interactive = true;
      model.on('hit', () => tapHandlerRef.current());
    } catch {
      // hitが使えないモデルでは下の座標判定に任せる
    }
    // モデルが持っているパラメータのIDを全部ブラウザのコンソールに表示する
    console.log('モデルのパラメータ一覧:', (model.internalModel.coreModel as any)._parameterIds);
  };
  // 切り替えボタン（描画側）から最新の読み込み処理を呼べるようにrefへ入れておく
  loadModelRef.current = loadModel;

  // キャラクター切り替え処理
  const switchCharacter = (id: CharacterId) => {
    if (id === characterRef.current.id) return;
    characterRef.current = CHARACTERS[id];
    setCharacterId(id);
    setTranscript('');
    setAiReply('');
    changeExpression('normal');
    setAgentState('待機中...');
    // 切り替えたキャラとの最後の会話を表示に戻す
    const target = id === 'hiyori' ? hiyoriHistory.history : harutoHistory.history;
    if (target.length > 0) applyRestoredHistory(target);
    loadModelRef.current?.(id);
  };

  // Live2D の準備と描画を行う処理（初回のみ: 土台を作って最初のモデルを読み込む）
  const handleLive2DLoad = async () => {
    try {
      const PIXI = await import('pixi.js');
      (window as any).PIXI = PIXI;

      const width = window.innerWidth;
      const height = window.innerHeight;

      const app = new PIXI.Application({
        view: canvasRef.current as HTMLCanvasElement,
        autoStart: true,
        backgroundAlpha: 0,
        width: width,
        height: height,
        resizeTo: window,
      });
      appRef.current = app;

      window.addEventListener('resize', () => resizeRef.current?.());

      // 予備のタップ判定: キャンバスへのタップ位置がモデルの表示範囲内なら反応する
      // （HitAreasが無いモデルでもタップ反応が効くようにするためのもの）
      canvasRef.current?.addEventListener('pointerdown', (event) => {
        if (!modelRef.current) return;
        const bounds = modelRef.current.getBounds();
        // 端の透明部分では反応しにくいよう、横幅を少し内側に絞る
        const marginX = bounds.width * 0.15;
        if (
          event.clientX >= bounds.x + marginX &&
          event.clientX <= bounds.x + bounds.width - marginX &&
          event.clientY >= bounds.y &&
          event.clientY <= bounds.y + bounds.height
        ) {
          tapHandlerRef.current();
        }
      });

      // 表情の上書き処理。モデルの内部更新で「モーション再生の後・描画計算の直前」に
      // 発生する beforeModelUpdate イベントに登録して使う。
      // それ以外のタイミングで書き換えても、モーションの値で上書きされたり、
      // 描画計算に間に合わなかったりして、感情と違う顔になってしまうため
      applyEmotionRef.current = (model: any) => {
        const coreModel = model.internalModel.coreModel;
        const config = characterRef.current;
        const emotion = currentEmotionRef.current;

        // 泣くモーション再生中は、涙パラメータだけモーション側に任せる
        const tearByMotion = Date.now() < sadMotionUntilRef.current;
        const skipTear = (paramId: string) => tearByMotion && paramId.includes('TEAR');
        // 基本の真顔に戻す
        for (const [paramId, value] of Object.entries(config.baseParams)) {
          if (skipTear(paramId)) continue;
          coreModel.setParameterValueById(paramId, value);
        }
        // 感情に合わせて上書きする
        if (emotion === 'happy' || emotion === 'sad' || emotion === 'angry') {
          for (const [paramId, value] of Object.entries(config.emotionParams[emotion])) {
            if (skipTear(paramId)) continue;
            coreModel.setParameterValueById(paramId, value);
          }
        }
        // 悲しい顔（目を閉じている）から戻るときは、目を開き直す。
        // 通常時はまばたきを邪魔しないよう、目の開きには触らない
        if (prevEmotionRef.current === 'sad' && emotion !== 'sad') {
          for (const paramId of config.eyeOpenIds) {
            coreModel.setParameterValueById(paramId, 1.0);
          }
        }
        prevEmotionRef.current = emotion;
      };

      await loadModelRef.current?.(characterRef.current.id);
    } catch (error) {
      console.error('Live2Dの表示エラー:', error);
      alert('Live2Dの読み込みに失敗しました。');
    }
  };

  return (
    <>
      <Script
        src="https://cdn.jsdelivr.net/npm/live2dcubismcore@1.0.2/live2dcubismcore.min.js"
        strategy="afterInteractive"
        onLoad={handleLive2DLoad}
      />

      <div
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '100vw',
          height: '100vh',
          overflow: 'hidden',
          fontFamily: 'sans-serif',
        }}
      >
        {/* 背景画像 */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            backgroundImage: `url("${character.backgroundPath}")`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            zIndex: -1,
          }}
        />

        {/* キャラクター切り替えボタン */}
        <div
          style={{
            position: 'absolute',
            top: '16px',
            left: '16px',
            display: 'flex',
            gap: '8px',
            zIndex: 20,
          }}
        >
          {(['hiyori', 'haruto'] as CharacterId[]).map((id) => (
            <button
              key={id}
              onClick={() => switchCharacter(id)}
              style={{
                backgroundColor: characterId === id ? '#1abc9c' : 'rgba(255, 255, 255, 0.9)',
                backdropFilter: 'blur(5px)',
                border: 'none',
                borderRadius: '20px',
                padding: '8px 16px',
                fontSize: '13px',
                fontWeight: 'bold',
                color: characterId === id ? '#fff' : '#333',
                boxShadow: '0 2px 10px rgba(0,0,0,0.15)',
                cursor: 'pointer',
              }}
            >
              {CHARACTERS[id].displayName}
            </button>
          ))}
        </div>

        {/* 履歴表示ボタン */}
        <button
          onClick={() => setShowHistoryModal(true)}
          style={{
            position: 'absolute',
            top: '16px',
            right: '16px',
            backgroundColor: 'rgba(255, 255, 255, 0.9)',
            backdropFilter: 'blur(5px)',
            border: 'none',
            borderRadius: '20px',
            padding: '8px 16px',
            fontSize: '13px',
            fontWeight: 'bold',
            color: '#333',
            boxShadow: '0 2px 10px rgba(0,0,0,0.15)',
            cursor: 'pointer',
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          📜 会話履歴 ({history.length / 2}件)
        </button>

        {/* Live2D キャンバス（タップ反応のためタップを受け取る。操作パネルは上の層にあるので邪魔しない） */}
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'auto',
            zIndex: 1,
          }}
        />

        {/* 操作パネル本体 */}
        <div className="control-panel">
          {/* 状態表示 */}
          <div
            style={{
              backgroundColor: 'rgba(255, 255, 255, 0.85)',
              backdropFilter: 'blur(5px)',
              padding: '4px 14px',
              borderRadius: '20px',
              fontSize: '11px',
              fontWeight: 'bold',
              color: '#333',
              boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
            }}
          >
            状態: {agentState}
          </div>

          {/* あなたの発言 */}
          <div
            style={{
              width: '100%',
              padding: '8px 12px',
              backgroundColor: 'rgba(255, 255, 255, 0.85)',
              backdropFilter: 'blur(5px)',
              borderRadius: '12px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
              color: '#333',
              textAlign: 'center',
            }}
          >
            <p style={{ margin: 0, fontSize: '11px', color: '#666' }}>あなた：</p>
            <p style={{ margin: '2px 0 0 0', fontSize: '13px', fontWeight: '500', lineHeight: '1.2' }}>
              {transcript || '（話しかけてください）'}
            </p>
          </div>

          {/* ひよりちゃんの返事 */}
          <div
            style={{
              width: '100%',
              padding: '10px 12px',
              backgroundColor: 'rgba(232, 248, 245, 0.9)',
              backdropFilter: 'blur(5px)',
              borderBottom: '3px solid #1abc9c',
              borderRadius: '12px',
              boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
              color: '#333',
              textAlign: 'center',
            }}
          >
            <p style={{ margin: 0, fontSize: '11px', color: '#16a085', fontWeight: 'bold' }}>
              {character.replyLabel}
            </p>
            <p style={{ margin: '2px 0 0 0', fontSize: '14px', lineHeight: '1.3', fontWeight: 'bold' }}>
              {aiReply || '（AIのお返事）'}
            </p>
          </div>

          {/* テキスト入力フォーム */}
          <div className="input-group">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleTextSubmit()}
              placeholder="メッセージを入力..."
              disabled={isThinking}
              style={{
                flex: 1,
                padding: '12px',
                borderRadius: '30px',
                border: 'none',
                fontSize: '14px',
                outline: 'none',
                boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
              }}
            />
            <button
              onClick={handleTextSubmit}
              disabled={isThinking || !inputText.trim()}
              style={{
                padding: '0 20px',
                backgroundColor: isThinking || !inputText.trim() ? '#bdc3c7' : '#3498db',
                color: '#fff',
                border: 'none',
                borderRadius: '30px',
                fontWeight: 'bold',
                cursor: isThinking || !inputText.trim() ? 'not-allowed' : 'pointer',
                boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
              }}
            >
              送信
            </button>
          </div>

          {/* 話しかけるボタン */}
          <button
            onClick={handleTalkButton}
            disabled={isThinking}
            style={{
              width: '100%',
              padding: '12px 0',
              fontSize: '16px',
              fontWeight: 'bold',
              color: '#fff',
              backgroundColor: isRecording ? '#e74c3c' : isThinking ? '#95a5a6' : '#333',
              border: 'none',
              borderRadius: '30px',
              cursor: isThinking ? 'not-allowed' : 'pointer',
              boxShadow: '0 4px 10px rgba(0,0,0,0.2)',
              transition: 'all 0.3s ease',
            }}
          >
            {isRecording ? '録音を停止する' : isThinking ? '考え中...' : '話しかける'}
          </button>
        </div>

        {/* 会話履歴モーダル */}
        {showHistoryModal && (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              width: '100vw',
              height: '100vh',
              backgroundColor: 'rgba(0, 0, 0, 0.5)',
              backdropFilter: 'blur(4px)',
              zIndex: 100,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              padding: '20px',
            }}
            onClick={() => setShowHistoryModal(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: '500px',
                maxHeight: '80vh',
                backgroundColor: '#fff',
                borderRadius: '16px',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '0 10px 30px rgba(0,0,0,0.3)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '16px 20px',
                  borderBottom: '1px solid #eee',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  backgroundColor: '#f8f9fa',
                }}
              >
                <h3 style={{ margin: 0, fontSize: '16px', color: '#333' }}>📜 会話履歴</h3>
                {history.length > 0 && (
                  <button
                    onClick={() => {
                      if (window.confirm('会話履歴を全部消しますか？')) clearHistory();
                    }}
                    style={{
                      background: 'none',
                      border: '1px solid #e74c3c',
                      borderRadius: '16px',
                      padding: '4px 12px',
                      fontSize: '12px',
                      cursor: 'pointer',
                      color: '#e74c3c',
                      marginLeft: 'auto',
                      marginRight: '8px',
                    }}
                  >
                    履歴を消す
                  </button>
                )}
                <button
                  onClick={() => setShowHistoryModal(false)}
                  style={{
                    background: 'none',
                    border: 'none',
                    fontSize: '20px',
                    cursor: 'pointer',
                    color: '#888',
                  }}
                >
                  ✕
                </button>
              </div>

              <div
                style={{
                  padding: '16px',
                  overflowY: 'auto',
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                {history.length === 0 ? (
                  <p style={{ textAlign: 'center', color: '#999', margin: '30px 0' }}>
                    まだ会話の履歴がありません。
                  </p>
                ) : (
                  history.map((item, index) => {
                    const isUser = item.role === 'user';
                    return (
                      <div
                        key={index}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: isUser ? 'flex-end' : 'flex-start',
                        }}
                      >
                        <span style={{ fontSize: '11px', color: '#888', marginBottom: '2px' }}>
                          {isUser ? 'あなた' : character.displayName}
                        </span>
                        <div
                          style={{
                            maxWidth: '80%',
                            padding: '10px 14px',
                            borderRadius: '16px',
                            backgroundColor: isUser ? '#3498db' : '#e8f8f5',
                            color: isUser ? '#fff' : '#2c3e50',
                            borderBottomRightRadius: isUser ? '2px' : '16px',
                            borderBottomLeftRadius: isUser ? '16px' : '2px',
                            fontSize: '14px',
                            lineHeight: '1.4',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                          }}
                        >
                          {item.text}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>

   {/* ＝ ★ 画面向きに完璧対応するスタイル ＝ */}
      <style dangerouslySetInnerHTML={{ __html: `
        /* 全画面で共通のスタイル */
        .control-panel {
          position: absolute;
          left: 50%;
          transform: translateX(-50%);
          width: 92%;
          max-width: 480px;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          z-index: 10;
        }

        .input-group {
          display: flex;
          width: 100%;
          gap: 8px;
          margin-top: 4px;
        }

        /* ① 横画面（PCまたはスマホ横持ち）のときの配置 */
        @media (orientation: landscape) {
          .control-panel {
            bottom: 20px !important;
          }
        }

        /* ② 縦画面（スマホ縦持ち）のときだけの配置 */
        @media (orientation: portrait) {
          .control-panel {
            bottom: 120px !important;
          }
        }
      `}} />
    </>
  );
}
