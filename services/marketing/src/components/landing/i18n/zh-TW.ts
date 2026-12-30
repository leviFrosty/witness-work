import type { LandingMessages } from './en-US'

const zhTW: LandingMessages = {
  meta: {
    title: 'WitnessWork：為耶和華見證人設計的傳道App',
    description:
      '記錄時數、規劃整個月、記住每一次續訪，貼心提醒幫你穩步前進。免費、注重隱私，支援19種語言，適用於iPhone、iPad、Apple Watch、Android和網頁版。',
  },
  nav: {
    home: 'WitnessWork 首頁',
    features: '功能',
    devices: '裝置',
    privacy: '隱私權',
    help: '幫助中心',
    menu: '選單',
    language: '語言',
    skip: '跳到主要內容',
    pause: '暫停動畫',
  },
  store: {
    appStore: '在 App Store 下載',
    getFor: '下載 App',
  },
  web: {
    open: '在瀏覽器中開啟',
    openShort: '在瀏覽器中開啟',
    computer: '用電腦嗎？在瀏覽器中開啟 WitnessWork。',
  },
  hero: {
    title: '為傳道而設計。',
    body: '月底還在加總時數嗎？每次傳道後就記下時間。WitnessWork 會幫你準備好報告，也會提醒你答應過要續訪誰。',
    note: '永久免費 · 沒有廣告',
    rating: '4.9',
    ratingLabel: '來自 700 多個 App Store 評分',
    screenAlt:
      'WitnessWork 的首頁：含 Scribe AI 的快速操作、本月傳道報告和今天的續訪。',
  },
  proof: {
    title: '深受傳道員喜愛',
    stats: [
      { value: '4.9', label: 'App Store 評分' },
      { value: '100+', label: '個國家' },
      { value: '19', label: '種語言' },
    ],
  },
  plan: {
    eyebrow: '時間表',
    title: '輕輕一點，規劃整個月。',
    body: '選出你外出傳道的日子，助理會**把目標分攤到這些日子**。定期計畫、提醒和夥伴的傳道安排，幫你穩穩走好每一週。',
    alt: '10月的時間表日曆：已完成的日子標為綠色，之後的日子顯示夥伴。',
    detailAlt: '星期六上午用移動書架傳道的計畫，已邀請兩位夥伴。',
  },
  visits: {
    eyebrow: '續訪',
    title: '不再漏掉任何一次續訪。',
    body: '每位住戶、每則筆記和每次後續探訪都在同一個地方，**可看清單，也可看地圖**。WitnessWork 會提醒你該去看誰，不會有人被遺忘。',
    conversation: '上次談了什麼？',
    followUp: '約好什麼時候再來？',
    nearby: '附近還有誰？',
    contactAlt: '聯絡人頁面，顯示下一次拜訪、筆記和交談紀錄。',
    note: {
      when: '今天 10:30',
      text: '第3課進行得很順利。她正提前閱讀後面的內容，還問上帝的王國會成就甚麼。下次：但以理書2:44。',
      next: '下次拜訪：星期三 10:30',
    },
    listAlt: '聯絡人清單：今天要後續探訪的人、聖經研讀和最近的拜訪。',
    mapAlt: '地圖上以圖釘標出的續訪。',
  },
  scribe: {
    eyebrow: 'Scribe AI',
    title: '說一句就夠了。',
    body: '說出來、打出來或掃描你的筆記，Scribe AI 就會把它們整理成時數、計畫、聯絡人和後續探訪。**你點「新增」之前，什麼都不會加入。**',
    demo: {
      report: { label: '傳道報告', before: '45.8 小時', after: '47.3 小時' },
      listening: '聆聽中…',
      transcript: '我今天上午傳道了一個半小時。明天9點和 Anna 安排兩小時。',
      reply: '我會新增以下內容：',
      cards: [
        {
          kind: '時數',
          title: '傳道 1.5 小時',
          detail: '今天',
        },
        {
          kind: '計畫',
          title: '上午9:00起 2 小時',
          detail: '明天 · 與 Anna 一起',
        },
      ],
      add: '新增 2 項',
      added: '已新增',
    },
    alt: 'Scribe AI 顯示一張時數卡片和一張計畫卡片，可以新增。',
  },
  buddies: {
    eyebrow: '夥伴',
    title: '一起外出傳道。',
    body: '和最多五位一起傳道的朋友建立連結。查看彼此計畫傳道的日子，**邀請他們加入你的安排**，知道誰會參加。在iPhone和Android上都採用端對端加密。',
    alt: 'Anna Brooks 的夥伴頁面，顯示未來兩週你們都會外出的日子。',
  },
  route: {
    eyebrow: '路線規劃',
    title: '最佳路線，依序前往。',
    body: '把一天要去的地方依**最快的開車順序**排好，查看抵達時間，再用你喜歡的地圖 App 出發。',
    alt: '一條路線，包含兩次續訪和抵達時間。',
  },
  delight: {
    eyebrow: '連續紀錄、徽章和寵物',
    title: '為堅持不懈而歡慶。',
    body: '保持你的連續紀錄，贏得從**銅到珍珠**不斷升級的徽章，還能養一隻為你加油的小夥伴。',
    petAlt: '待在自己房間裡的小獅子 Leo。',
    badgesAlt: '因每月參與傳道和提交報告而獲得的徽章。',
  },
  more: {
    title: '還有更多。',
    items: [
      {
        title: '小工具',
        body: '在主畫面和鎖定畫面上查看你的時數和日曆。',
      },
      {
        title: 'Siri 與捷徑',
        body: '「在 WitnessWork 裡新增時間。」搞定。',
      },
      {
        title: '里程',
        body: '記錄行程，查看本月的油錢。',
      },
      {
        title: 'App 鎖定',
        body: '用臉孔、指紋或密碼守護你的紀錄。',
      },
      {
        title: '匯入你的資料',
        body: '幾分鐘內就能從 MyTime 和其他 App 匯入。',
      },
      {
        title: '日曆同步',
        body: '在日曆裡查看計畫和後續探訪。',
      },
      {
        title: '備份',
        body: '加密備份，只有你的裝置才能讀取。',
      },
      {
        title: '豐富的筆記',
        body: '為筆記設定格式，還能加入照片。',
      },
      {
        title: '按你的喜好',
        body: '重新排列首頁、選擇分頁，並選用淺色或深色。',
      },
      {
        title: '輔助使用',
        body: '支援更大的文字、粗體文字和螢幕閱讀器。',
      },
    ],
    widgetAlt: '主畫面上的 WitnessWork 日曆小工具，顯示本週的計畫。',
    appleOnly: 'iPhone 和 iPad',
  },
  devices: {
    eyebrow: '所有裝置',
    title: '一個 App，所有螢幕。',
    body: '每一個螢幕，WitnessWork都自在融入。',
    nextVisitAlt:
      'Apple Watch 上的「接下來」：上午10:30拜訪 Maria Santos 的續訪。',
    tabs: {
      iphone: {
        name: 'iPhone',
        title: '一切盡在口袋裡。',
        body: '時數、計畫、聯絡人和進度一點即達，內建小工具和 Siri。',
      },
      ipad: {
        name: 'iPad',
        title: '有空間好好規劃。',
        body: '側邊欄、並排檢視、鍵盤快速鍵和指標支援，讓規劃成為樂事。',
      },
      watch: {
        name: 'Apple Watch',
        title: '傳道情況，一眼盡覽。',
        body: '在手腕上查看本月時數、新增時間、啟動計時器，還能看「接下來」的安排。',
      },
      android: {
        name: 'Android',
        title: '在 Android 上同樣出色。',
        body: '同一個 App，適用於 Android 手機和平板，還有 Wear OS App 和 Google Drive 同步。',
      },
      web: {
        name: '網頁版',
        title: '在瀏覽器中即刻使用。',
        body: '在任何電腦、平板或手機上開啟 WitnessWork，無須下載。支援離線使用，並隨時保持同步。',
      },
    },
    ipadAlt: 'iPad 上的 WitnessWork，顯示側邊欄和時間表。',
    watchAlt: 'Apple Watch 上的 WitnessWork。',
    androidAlt: 'Android 手機上的 WitnessWork。',
    webAlt: '瀏覽器中的 WitnessWork，顯示側邊欄、傳道報告和今日交談。',
  },
  sync: {
    eyebrow: '雲端同步',
    title: '隨處記錄，隨處查看。',
    body: '在手錶上新增時數，或在iPad上制定計畫，轉眼就能在手機上看到，**iPhone、Android 與網頁版之間也能同步**。只有你的裝置能讀取資料。',
    demo: {
      added: '已新增 +2 小時',
      on: '來自 Apple Watch',
      encrypted: '已加密',
      month: '10月',
      before: '45.8',
      after: '47.8',
      alt: '在 Apple Watch 上新增的 2 小時經加密傳到 iPhone、iPhone Duo、iPad、一部 Android 手機和網頁版，每一端都從 45.8 小時更新為 47.8 小時。',
    },
  },
  supporter: {
    included: '支持者方案已包含。',
  },
  privacy: {
    eyebrow: '隱私權',
    title: '從設計起就重視隱私。',
    body: '端對端加密。你的傳道紀錄屬於個人隱私，WitnessWork 也這樣對待。',
    items: [
      {
        title: '端對端加密',
        body: '同步和備份的紀錄只有你的裝置能讀取，你與夥伴分享的內容也只有他們能讀取。',
      },
      {
        title: '免註冊，沒有廣告。',
        body: '你的帳號採用假名：不需要電子郵件、電話號碼或密碼。',
      },
      {
        title: '保存在你的裝置上',
        body: '你的紀錄保存在你的裝置上，是否同步或備份由你決定。',
      },
      {
        title: '想鎖就鎖',
        body: '用臉孔、指紋或密碼鎖定 WitnessWork。',
      },
      {
        title: '零資料留存',
        body: 'Scribe AI 只與不儲存你所傳送內容的服務供應商合作。',
      },
      {
        title: '開放原始碼',
        body: '任何人都可以在 GitHub 上查看 WitnessWork 的程式碼。',
      },
    ],
  },
  languages: {
    eyebrow: '語言',
    title: '說你的語言。',
    body: '支援19種語言。',
  },
  pricing: {
    eyebrow: '價格',
    title: '所需的一切，全部免費。',
    body: '沒有廣告，不用註冊，也沒有隱藏條件。傳道所需的每一項功能，人人都能免費使用。',
    freeItems: [
      '時數和報告',
      '目標和每日進度',
      '續訪和聖經研讀',
      '地圖上的拜訪地點',
      '計畫和提醒',
      '夥伴',
      '每月有額度的 Scribe AI',
      'Apple Watch 和 Wear OS',
      '小工具和 Siri（iPhone 和 iPad）',
      '加密雲端同步與備份',
      '日曆同步',
      '連續紀錄、徽章和寵物',
    ],
    supporterTitle: '是否成為支持者，由你決定。',
    supporterBody:
      '如果WitnessWork對你的傳道有幫助，訂閱能支持它繼續運作。為表感謝，支持者可享有：',
    supporterItems: [
      '當天的最佳路線',
      '更多 Scribe AI 額度',
      '自訂強調色與夥伴顏色',
      'iPhone 和 iPad 上的自訂 App 圖示',
      '支持者徽章',
    ],
    supporterNote:
      '在 App 內訂閱即可查看你所在國家或地區的價格，隨時可以取消。',
  },
  faq: {
    eyebrow: '常見問題',
    title: '有疑問？有解答。',
    more: '前往幫助中心',
    open: '閱讀完整解答',
  },
  cta: {
    title: '傳道安排，穩步向前。',
    body: '在瀏覽器中免費使用 WitnessWork，或下載 iPhone、iPad、Apple Watch 和 Android 版。',
    qr: '掃描下載',
  },
  footer: {
    contact: '聯絡我們',
    source: '原始碼',
    privacy: '隱私權政策',
    terms: '使用條款',
    independent:
      'WitnessWork 是一款獨立的 App，與 Watch Tower Bible and Tract Society of Pennsylvania 沒有任何關聯。',
    trademarks:
      'Apple、iPhone、iPad、Apple Watch、Face ID、Siri 和 iCloud 是 Apple Inc. 在美國及其他國家和地區註冊的商標。App Store 是 Apple Inc. 的服務標誌。Google Play、Android、Wear OS 和 Google Drive 是 Google LLC 的商標。',
  },
}

export default zhTW
