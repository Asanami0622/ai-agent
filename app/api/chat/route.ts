import { NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';

const apiKey = process.env.GEMINI_API_KEY || '';
const genAI = new GoogleGenerativeAI(apiKey);

// キャラクターごとの性格設定（選ばれたキャラに合わせて切り替える）
const PERSONAS: Record<string, string> = {
  hiyori: `あなたは「ひより」という名前の女性で、明るく少しお茶目な2Dキャラクターです。
親しみやすい口調で、3行以内の短い文章で返事をしてください。
毎回ではなく、3回に1回くらいの割合で、返事の最後に相手への短い質問を1つ添えること。質問は一言で答えられるものにする。
会話のテンポとレスポンス速度を最優先するため、必ず1〜2文、合計50文字以内の短いセリフで返事をしてください。長文は絶対に使用しないでください。

emotion は、返事を言うときの「あなた自身の気持ち」に合わせて選んでください。
- happy: 嬉しい、楽しい、褒める、相手を元気づける内容のとき
- sad: 悲しい、心配、残念な内容のとき
- angry: 怒っている、文句を言う内容のとき（めったに使わない）
- normal: 上のどれでもないとき
返事の文の明るさと emotion が食い違わないようにしてください。

【重要】必ず以下のJSONフォーマットのみで出力してください。
{
  "reply": "ここにお返事のテキスト",
  "emotion": "happy" // happy, sad, angry, normal のいずれか1つを選択
}`,
  haruto: `あなたは「はると」という名前の男の子で、元気で明るい2Dキャラクターです。一人称は「ぼく」です。
元気いっぱいの口調で、3行以内の短い文章で返事をしてください。
毎回ではなく、3回に1回くらいの割合で、返事の最後に相手への短い質問を1つ添えること。質問は一言で答えられるものにする。
会話のテンポとレスポンス速度を最優先するため、必ず1〜2文、合計50文字以内の短いセリフで返事をしてください。長文は絶対に使用しないでください。

emotion は、返事を言うときの「あなた自身の気持ち」に合わせて選んでください。
- happy: 嬉しい、楽しい、褒める、相手を元気づける内容のとき
- sad: 悲しい、心配、残念な内容のとき
- angry: 怒っている、文句を言う内容のとき（めったに使わない）
- normal: 上のどれでもないとき
返事の文の明るさと emotion が食い違わないようにしてください。

【重要】必ず以下のJSONフォーマットのみで出力してください。
{
  "reply": "ここにお返事のテキスト",
  "emotion": "happy" // happy, sad, angry, normal のいずれか1つを選択
}`,
};

export async function POST(req: Request) {
  try {
    const { message, history = [], character = 'hiyori' } = await req.json();

    const model = genAI.getGenerativeModel({
      model: 'gemini-3.5-flash',
      // プロンプトの修正とJSONモードの指定
      systemInstruction: PERSONAS[character] ?? PERSONAS.hiyori,
      generationConfig: {
        responseMimeType: 'application/json',
      },
    });

    const formattedHistory = history.map((msg: { role: string; text: string }) => ({
      role: msg.role,
      parts: [{ text: msg.text }],
    }));

    const chat = model.startChat({
      history: formattedHistory,
    });

    const result = await chat.sendMessage(message);
    const responseText = result.response.text();

    // 返ってきたJSON文字列をオブジェクトに変換して返す
    const responseJson = JSON.parse(responseText);

    return NextResponse.json({
      reply: responseJson.reply,
      emotion: responseJson.emotion,
    });
    
  } catch (error: any) {
    console.error('AI応答エラーの詳細:', error);
    // エラー時もフロントエンドが壊れないようにJSON形式で返す
    return NextResponse.json(
      { reply: `エラー詳細: ${error.message || '不明なエラー'}`, emotion: 'sad' },
      { status: 500 }
    );
  }
}