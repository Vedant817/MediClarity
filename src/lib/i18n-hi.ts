// Hindi strings for the public core journeys (Goal 7/7): landing hero
// and the sample report page. This is intentionally scoped — the full
// authenticated app UI remains English until a complete i18n framework
// lands (recorded limitation in docs/agent/PROGRESS.md). Translations
// are reviewed for plain language; medical terms stay with the values
// the lab printed.
export const HINDI_COPY = {
  heroKicker: "उन टेस्टों के लिए जिन्हें आप बार-बार कराते हैं",
  heroTitle: "निकालें। रुझान देखें। डॉक्टर से साझा करें।",
  heroSub:
    "लैब PDF या फ़ोन फ़ोटो अपलोड करें — MediClarity हर रिज़ल्ट को आपकी लैब द्वारा छपी रेंज और उसके स्रोत के लिंक के साथ निकालता है, दोबारा कराए गए टेस्टों के रुझान दिखाता है, और डॉक्टर से साझा करने के लिए साफ़ सारांश या छपने योग्य डॉक्टर पैकेट तैयार करता है।",
  heroStep1: "निकालें — PDF या फ़ोटो, स्रोत से जुड़ा हुआ",
  heroStep2: "रुझान — हर दोबारा टेस्ट, एक ही चार्ट में",
  heroStep3: "साझा करें — समय-सीमित लिंक या डॉक्टर पैकेट",
  heroCtaPrimary: "3 मुफ़्त रिपोर्ट से शुरू करें",
  heroCtaSample: "पहले नमूना रिपोर्ट देखें",
  heroDisclaimer:
    "केवल जानकारी के लिए, चिकित्सा सलाह या निदान नहीं। रिज़ल्ट और ज़रूरी लक्षणों पर हमेशा योग्य डॉक्टर से सलाह लें।",
  sampleCardTitle: "रिपोर्ट कैसी दिखती है",
  sampleHeaders: ["टेस्ट", "रिज़ल्ट", "छपी हुई रेंज", "रेंज की स्थिति"],
  sampleUploadOwn: "अपनी रिपोर्ट अपलोड करें (मुफ़्त)",
} as const;

export type HindiCopyKey = keyof typeof HINDI_COPY;
