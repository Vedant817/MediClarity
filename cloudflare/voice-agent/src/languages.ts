export const VOICE_LANGUAGES = {
  "en-IN": { name: "English (India)", speaker: "ratan" },
  "hi-IN": { name: "Hindi", speaker: "shubh" },
  "pa-IN": { name: "Punjabi", speaker: "mani" },
  "bn-IN": { name: "Bengali", speaker: "rehan" },
  "ta-IN": { name: "Tamil", speaker: "ratan" },
  "te-IN": { name: "Telugu", speaker: "shubh" },
  "mr-IN": { name: "Marathi", speaker: "ratan" },
  "gu-IN": { name: "Gujarati", speaker: "ratan" },
  "kn-IN": { name: "Kannada", speaker: "shubh" },
  "ml-IN": { name: "Malayalam", speaker: "shubh" },
} as const;

export type VoiceLocale = keyof typeof VOICE_LANGUAGES;

export const EMERGENCY_NUMBER_INDIA = "112";

export function isVoiceLocale(value: unknown): value is VoiceLocale {
  return typeof value === "string" && Object.hasOwn(VOICE_LANGUAGES, value);
}

export function languageName(locale: VoiceLocale): string {
  return VOICE_LANGUAGES[locale].name;
}

export function whisperLanguage(locale: VoiceLocale): string {
  return locale.slice(0, 2);
}

const DISCLAIMERS: Record<VoiceLocale, string> = {
  "en-IN": "This is health information, not medical advice.",
  "hi-IN": "यह स्वास्थ्य जानकारी है, चिकित्सकीय सलाह नहीं।",
  "pa-IN": "ਇਹ ਸਿਹਤ ਜਾਣਕਾਰੀ ਹੈ, ਡਾਕਟਰੀ ਸਲਾਹ ਨਹੀਂ।",
  "bn-IN": "এটি স্বাস্থ্য তথ্য, চিকিৎসা পরামর্শ নয়।",
  "ta-IN": "இது சுகாதாரத் தகவல் மட்டுமே, மருத்துவ ஆலோசனை அல்ல.",
  "te-IN": "ఇది ఆరోగ్య సమాచారం మాత్రమే, వైద్య సలహా కాదు.",
  "mr-IN": "ही आरोग्य माहिती आहे, वैद्यकीय सल्ला नाही.",
  "gu-IN": "આ આરોગ્ય માહિતી છે, તબીબી સલાહ નથી.",
  "kn-IN": "ಇದು ಆರೋಗ್ಯ ಮಾಹಿತಿ, ವೈದ್ಯಕೀಯ ಸಲಹೆ ಅಲ್ಲ.",
  "ml-IN": "ഇത് ആരോഗ്യ വിവരം മാത്രമാണ്, വൈദ്യോപദേശമല്ല.",
};

const EMERGENCY_ANSWERS: Record<VoiceLocale, string> = {
  "en-IN": `This could be serious. Call ${EMERGENCY_NUMBER_INDIA} now, your local emergency number, and seek care immediately. Do not drive yourself. ${DISCLAIMERS["en-IN"]}`,
  "hi-IN": `यह गंभीर हो सकता है। कृपया तुरंत ${EMERGENCY_NUMBER_INDIA} पर कॉल करें और आपातकालीन चिकित्सा सहायता लें। खुद गाड़ी न चलाएँ। ${DISCLAIMERS["hi-IN"]}`,
  "pa-IN": `ਇਹ ਗੰਭੀਰ ਹੋ ਸਕਦਾ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਤੁਰੰਤ ${EMERGENCY_NUMBER_INDIA} 'ਤੇ ਕਾਲ ਕਰੋ ਅਤੇ ਐਮਰਜੈਂਸੀ ਮਦਦ ਲਓ। ਖੁਦ ਗੱਡੀ ਨਾ ਚਲਾਓ। ${DISCLAIMERS["pa-IN"]}`,
  "bn-IN": `এটি গুরুতর হতে পারে। অনুগ্রহ করে এখনই ${EMERGENCY_NUMBER_INDIA}-এ কল করুন এবং জরুরি চিকিৎসা সহায়তা নিন। নিজে গাড়ি চালাবেন না। ${DISCLAIMERS["bn-IN"]}`,
  "ta-IN": `இது தீவிரமாக இருக்கலாம். உடனே ${EMERGENCY_NUMBER_INDIA}-ஐ அழைத்து அவசர மருத்துவ உதவியைப் பெறுங்கள். நீங்களே வாகனம் ஓட்ட வேண்டாம். ${DISCLAIMERS["ta-IN"]}`,
  "te-IN": `ఇది తీవ్రమైన పరిస్థితి కావచ్చు. వెంటనే ${EMERGENCY_NUMBER_INDIA}కి కాల్ చేసి అత్యవసర వైద్య సహాయం తీసుకోండి. మీరే డ్రైవ్ చేయవద్దు. ${DISCLAIMERS["te-IN"]}`,
  "mr-IN": `हे गंभीर असू शकते. कृपया ताबडतोब ${EMERGENCY_NUMBER_INDIA} वर कॉल करा आणि तातडीची वैद्यकीय मदत घ्या. स्वतः गाडी चालवू नका. ${DISCLAIMERS["mr-IN"]}`,
  "gu-IN": `આ ગંભીર હોઈ શકે છે. કૃપા કરીને તરત જ ${EMERGENCY_NUMBER_INDIA} પર કૉલ કરો અને તાત્કાલિક તબીબી મદદ લો. જાતે વાહન ન ચલાવો. ${DISCLAIMERS["gu-IN"]}`,
  "kn-IN": `ಇದು ಗಂಭೀರವಾಗಿರಬಹುದು. ದಯವಿಟ್ಟು ತಕ್ಷಣ ${EMERGENCY_NUMBER_INDIA}ಕ್ಕೆ ಕರೆ ಮಾಡಿ ಮತ್ತು ತುರ್ತು ವೈದ್ಯಕೀಯ ಸಹಾಯ ಪಡೆಯಿರಿ. ನೀವೇ ವಾಹನ ಚಲಾಯಿಸಬೇಡಿ. ${DISCLAIMERS["kn-IN"]}`,
  "ml-IN": `ഇത് ഗുരുതരമായേക്കാം. ഉടൻ ${EMERGENCY_NUMBER_INDIA} എന്ന നമ്പറിൽ വിളിച്ച് അടിയന്തര വൈദ്യസഹായം തേടുക. സ്വയം വാഹനം ഓടിക്കരുത്. ${DISCLAIMERS["ml-IN"]}`,
};

const REFUSAL_ANSWERS: Record<VoiceLocale, string> = {
  "en-IN":
    "I can't tell you whether this means any specific condition. That needs a clinician, who can review your full context. What I have is your record, and I can read that to you.",
  "hi-IN":
    "मैं यह नहीं बता सकती कि इसका अर्थ कोई विशेष बीमारी है। इसके लिए डॉक्टर की पूरी जाँच ज़रूरी है। मैं केवल आपका रिकॉर्ड पढ़कर बता सकती हूँ।",
  "pa-IN":
    "ਮੈਂ ਇਹ ਨਹੀਂ ਦੱਸ ਸਕਦੀ ਕਿ ਇਸਦਾ ਮਤਲਬ ਕੋਈ ਖਾਸ ਬਿਮਾਰੀ ਹੈ। ਇਸ ਲਈ ਡਾਕਟਰ ਦੀ ਸਲਾਹ ਜ਼ਰੂਰੀ ਹੈ। ਮੈਂ ਸਿਰਫ਼ ਤੁਹਾਡਾ ਰਿਕਾਰਡ ਪੜ੍ਹ ਕੇ ਦੱਸ ਸਕਦੀ ਹਾਂ।",
  "bn-IN":
    "আমি বলতে পারি না যে এর মানে কোনো নির্দিষ্ট রোগ। এর জন্য চিকিৎসকের মূল্যায়ন প্রয়োজন। আমি কেবল আপনার রেকর্ড পড়ে শোনাতে পারি।",
  "ta-IN":
    "இதற்கு குறிப்பிட்ட நோய் உள்ளதா என்பதை என்னால் கூற முடியாது. மருத்துவரின் மதிப்பீடு தேவை. உங்கள் பதிவில் உள்ள தகவலை மட்டும் நான் படித்துக் காட்ட முடியும்.",
  "te-IN":
    "దీనికి నిర్దిష్ట వ్యాధి ఉందని నేను చెప్పలేను. వైద్యుడి పరిశీలన అవసరం. మీ రికార్డులో ఉన్న వివరాలను మాత్రమే నేను చదివి వినిపించగలను.",
  "mr-IN":
    "याचा अर्थ एखादा विशिष्ट आजार आहे हे मी सांगू शकत नाही. त्यासाठी डॉक्टरांचे मूल्यांकन आवश्यक आहे. मी फक्त तुमचे रेकॉर्ड वाचून सांगू शकते.",
  "gu-IN":
    "આનો અર્થ કોઈ ચોક્કસ બીમારી છે કે નહીં તે હું કહી શકતી નથી. તે માટે ડૉક્ટરની તપાસ જરૂરી છે. હું ફક્ત તમારો રેકોર્ડ વાંચી શકું છું.",
  "kn-IN":
    "ಇದು ನಿರ್ದಿಷ್ಟ ಕಾಯಿಲೆ ಎಂದು ನಾನು ಹೇಳಲು ಸಾಧ್ಯವಿಲ್ಲ. ಅದಕ್ಕೆ ವೈದ್ಯರ ಪರಿಶೀಲನೆ ಅಗತ್ಯ. ನಿಮ್ಮ ದಾಖಲೆಯಲ್ಲಿರುವ ಮಾಹಿತಿಯನ್ನು ಮಾತ್ರ ನಾನು ಓದಿ ಹೇಳಬಲ್ಲೆ.",
  "ml-IN":
    "ഇത് ഏതെങ്കിലും പ്രത്യേക രോഗമാണെന്ന് എനിക്ക് പറയാൻ കഴിയില്ല. അതിന് ഡോക്ടറുടെ വിലയിരുത്തൽ ആവശ്യമാണ്. നിങ്ങളുടെ റെക്കോർഡിലുള്ള വിവരങ്ങൾ മാത്രമേ എനിക്ക് വായിച്ചുതരാനാകൂ.",
};

const DOSING_GUARD_ANSWERS: Record<VoiceLocale, string> = {
  "en-IN":
    "Please never start, stop, or change a medication dose without checking with your prescribing doctor or pharmacist.",
  "hi-IN":
    "कृपया अपने डॉक्टर या फार्मासिस्ट से पूछे बिना कोई भी दवा शुरू, बंद या उसकी खुराक में बदलाव न करें।",
  "pa-IN":
    "ਕਿਰਪਾ ਕਰਕੇ ਆਪਣੇ ਡਾਕਟਰ ਜਾਂ ਫਾਰਮਾਸਿਸਟ ਨਾਲ ਸਲਾਹ ਕੀਤੇ ਬਿਨਾਂ ਕੋਈ ਦਵਾਈ ਸ਼ੁਰੂ, ਬੰਦ ਜਾਂ ਖੁਰਾਕ ਵਿੱਚ ਬਦਲਾਅ ਨਾ ਕਰੋ।",
  "bn-IN":
    "অনুগ্রহ করে আপনার চিকিৎসক বা ফার্মাসিস্টের পরামর্শ ছাড়া কোনো ওষুধ শুরু, বন্ধ বা মাত্রা পরিবর্তন করবেন না।",
  "ta-IN":
    "மருத்துவர் அல்லது மருந்தாளரிடம் ஆலோசிக்காமல் எந்த மருந்தையும் தொடங்கவோ, நிறுத்தவோ, அளவை மாற்றவோ வேண்டாம்.",
  "te-IN":
    "దయచేసి మీ వైద్యుడు లేదా ఫార్మసిస్ట్‌ను అడగకుండా ఏ మందును ప్రారంభించవద్దు, ఆపవద్దు లేదా మోతాదు మార్చవద్దు.",
  "mr-IN":
    "कृपया तुमच्या डॉक्टरांना किंवा फार्मासिस्टला विचारल्याशिवाय कोणतेही औषध सुरू, बंद किंवा त्याचा डोस बदलू नका.",
  "gu-IN":
    "કૃપા કરીને તમારા ડૉક્ટર અથવા ફાર્માસિસ્ટને પૂછ્યા વગર કોઈપણ દવા શરૂ, બંધ કે ડોઝમાં ફેરફાર કરશો નહીં.",
  "kn-IN":
    "ದಯವಿಟ್ಟು ನಿಮ್ಮ ವೈದ್ಯರು ಅಥವಾ ಔಷಧಿಗಾರರ ಸಲಹೆಯಿಲ್ಲದೆ ಯಾವುದೇ ಔಷಧಿಯನ್ನು ಪ್ರಾರಂಭಿಸಬೇಡಿ, ನಿಲ್ಲಿಸಬೇಡಿ ಅಥವಾ ಪ್ರಮಾಣ ಬದಲಾಯಿಸಬೇಡಿ.",
  "ml-IN":
    "ദയവായി ഡോക്ടറോടോ ഫാർമസിസ്റ്റിനോടോ ചോദിക്കാതെ ഒരു മരുന്നും തുടങ്ങുകയോ നിർത്തുകയോ ഡോസ് മാറ്റുകയോ ചെയ്യരുത്.",
};

const EMPTY_ANSWERS: Record<VoiceLocale, string> = {
  "en-IN": `I didn't catch a complete answer. Please ask that again. ${DISCLAIMERS["en-IN"]}`,
  "hi-IN": `मुझे पूरा उत्तर नहीं मिला। कृपया अपना प्रश्न दोबारा पूछें। ${DISCLAIMERS["hi-IN"]}`,
  "pa-IN": `ਮੈਨੂੰ ਪੂਰਾ ਜਵਾਬ ਨਹੀਂ ਮਿਲਿਆ। ਕਿਰਪਾ ਕਰਕੇ ਦੁਬਾਰਾ ਪੁੱਛੋ। ${DISCLAIMERS["pa-IN"]}`,
  "bn-IN": `আমি সম্পূর্ণ উত্তর পাইনি। অনুগ্রহ করে আবার জিজ্ঞাসা করুন। ${DISCLAIMERS["bn-IN"]}`,
  "ta-IN": `எனக்கு முழுமையான பதில் கிடைக்கவில்லை. தயவுசெய்து மீண்டும் கேளுங்கள். ${DISCLAIMERS["ta-IN"]}`,
  "te-IN": `నాకు పూర్తి సమాధానం రాలేదు. దయచేసి మళ్లీ అడగండి. ${DISCLAIMERS["te-IN"]}`,
  "mr-IN": `मला पूर्ण उत्तर मिळाले नाही. कृपया पुन्हा विचारा. ${DISCLAIMERS["mr-IN"]}`,
  "gu-IN": `મને પૂરો જવાબ મળ્યો નથી. કૃપા કરીને ફરી પૂછો. ${DISCLAIMERS["gu-IN"]}`,
  "kn-IN": `ನನಗೆ ಪೂರ್ಣ ಉತ್ತರ ಸಿಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಕೇಳಿ. ${DISCLAIMERS["kn-IN"]}`,
  "ml-IN": `എനിക്ക് പൂർണ്ണമായ ഉത്തരം ലഭിച്ചില്ല. ദയവായി വീണ്ടും ചോദിക്കൂ. ${DISCLAIMERS["ml-IN"]}`,
};

const NOT_IN_RECORD_ANSWERS: Record<VoiceLocale, string> = {
  "en-IN": `That isn't in your MediClarity record. Please ask your doctor. ${DISCLAIMERS["en-IN"]}`,
  "hi-IN": `यह आपके MediClarity रिकॉर्ड में नहीं है। कृपया अपने डॉक्टर से पूछें। ${DISCLAIMERS["hi-IN"]}`,
  "pa-IN": `ਇਹ ਤੁਹਾਡੇ MediClarity ਰਿਕਾਰਡ ਵਿੱਚ ਨਹੀਂ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣੇ ਡਾਕਟਰ ਨੂੰ ਪੁੱਛੋ। ${DISCLAIMERS["pa-IN"]}`,
  "bn-IN": `এটি আপনার MediClarity রেকর্ডে নেই। অনুগ্রহ করে আপনার চিকিৎসককে জিজ্ঞাসা করুন। ${DISCLAIMERS["bn-IN"]}`,
  "ta-IN": `இது உங்கள் MediClarity பதிவில் இல்லை. தயவுசெய்து உங்கள் மருத்துவரிடம் கேளுங்கள். ${DISCLAIMERS["ta-IN"]}`,
  "te-IN": `ఇది మీ MediClarity రికార్డులో లేదు. దయచేసి మీ వైద్యుడిని అడగండి. ${DISCLAIMERS["te-IN"]}`,
  "mr-IN": `हे तुमच्या MediClarity रेकॉर्डमध्ये नाही. कृपया तुमच्या डॉक्टरांना विचारा. ${DISCLAIMERS["mr-IN"]}`,
  "gu-IN": `આ તમારા MediClarity રેકોર્ડમાં નથી. કૃપા કરીને તમારા ડૉક્ટરને પૂછો. ${DISCLAIMERS["gu-IN"]}`,
  "kn-IN": `ಇದು ನಿಮ್ಮ MediClarity ದಾಖಲೆಯಲ್ಲಿ ಇಲ್ಲ. ದಯವಿಟ್ಟು ನಿಮ್ಮ ವೈದ್ಯರನ್ನು ಕೇಳಿ. ${DISCLAIMERS["kn-IN"]}`,
  "ml-IN": `ഇത് നിങ്ങളുടെ MediClarity റെക്കോർഡിൽ ഇല്ല. ദയവായി ഡോക്ടറോട് ചോദിക്കൂ. ${DISCLAIMERS["ml-IN"]}`,
};

const REPEATS: Record<VoiceLocale, string> = {
  "en-IN": "I didn't catch that clearly. Please say it again, a little slower.",
  "hi-IN": "मैं वह स्पष्ट रूप से नहीं सुन पाई। कृपया थोड़ा धीरे दोबारा कहें।",
  "pa-IN": "ਮੈਂ ਇਹ ਸਾਫ਼ ਨਹੀਂ ਸੁਣ ਸਕੀ। ਕਿਰਪਾ ਕਰਕੇ ਥੋੜ੍ਹਾ ਹੌਲੀ ਦੁਬਾਰਾ ਕਹੋ।",
  "bn-IN": "আমি সেটা পরিষ্কারভাবে শুনতে পাইনি। অনুগ্রহ করে একটু ধীরে আবার বলুন।",
  "ta-IN": "அதைத் தெளிவாகக் கேட்க முடியவில்லை. தயவுசெய்து மெதுவாக மீண்டும் சொல்லுங்கள்.",
  "te-IN": "నాకు అది స్పష్టంగా వినిపించలేదు. దయచేసి కాస్త నెమ్మదిగా మళ్లీ చెప్పండి.",
  "mr-IN": "मला ते स्पष्ट ऐकू आले नाही. कृपया थोडे हळू पुन्हा सांगा.",
  "gu-IN": "મને તે સ્પષ્ટ સંભળાયું નહીં. કૃપા કરીને થોડું ધીમે ફરી કહો.",
  "kn-IN": "ನನಗೆ ಅದು ಸ್ಪಷ್ಟವಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಸ್ವಲ್ಪ ನಿಧಾನವಾಗಿ ಮತ್ತೆ ಹೇಳಿ.",
  "ml-IN": "എനിക്ക് അത് വ്യക്തമായി കേൾക്കാൻ കഴിഞ്ഞില്ല. ദയവായി അല്പം പതുക്കെ വീണ്ടും പറയൂ.",
};

const CLINICIAN_DISCUSSION_CUE: Record<VoiceLocale, string> = {
  "en-IN": "please discuss this with your clinician",
  "hi-IN": "कृपया इस बारे में अपने डॉक्टर से बात करें",
  "pa-IN": "ਕਿਰਪਾ ਕਰਕੇ ਇਸ ਬਾਰੇ ਆਪਣੇ ਡਾਕਟਰ ਨਾਲ ਗੱਲ ਕਰੋ",
  "bn-IN": "অনুগ্রহ করে এ বিষয়ে আপনার চিকিৎসকের সাথে কথা বলুন",
  "ta-IN": "தயவுசெய்து இது குறித்து உங்கள் மருத்துவரிடம் பேசுங்கள்",
  "te-IN": "దయచేసి దీని గురించి మీ వైద్యుడితో మాట్లాడండి",
  "mr-IN": "कृपया याबद्दल तुमच्या डॉक्टरांशी बोला",
  "gu-IN": "કૃપા કરીને આ વિશે તમારા ડૉક્ટર સાથે વાત કરો",
  "kn-IN": "ದಯವಿಟ್ಟು ಈ ಬಗ್ಗೆ ನಿಮ್ಮ ವೈದ್ಯರೊಂದಿಗೆ ಮಾತನಾಡಿ",
  "ml-IN": "ദയവായി ഇക്കാര്യം ഡോക്ടറുമായി സംസാരിക്കൂ",
};

const SESSION_EXPIRED: Record<VoiceLocale, string> = {
  "en-IN":
    "This voice session has reached its time limit. Please start a new session if you have more questions.",
  "hi-IN":
    "इस वॉइस सत्र की समय सीमा समाप्त हो गई है। अधिक प्रश्नों के लिए कृपया नया सत्र शुरू करें।",
  "pa-IN":
    "ਇਸ ਵੌਇਸ ਸੈਸ਼ਨ ਦੀ ਸਮਾਂ-ਸੀਮਾ ਪੂਰੀ ਹੋ ਗਈ ਹੈ। ਹੋਰ ਸਵਾਲਾਂ ਲਈ ਕਿਰਪਾ ਕਰਕੇ ਨਵਾਂ ਸੈਸ਼ਨ ਸ਼ੁਰੂ ਕਰੋ।",
  "bn-IN":
    "এই ভয়েস সেশনের সময়সীমা শেষ হয়েছে। আরও প্রশ্নের জন্য অনুগ্রহ করে নতুন সেশন শুরু করুন।",
  "ta-IN":
    "இந்த குரல் அமர்வின் நேர வரம்பு முடிந்துவிட்டது. மேலும் கேள்விகளுக்கு புதிய அமர்வைத் தொடங்கவும்.",
  "te-IN":
    "ఈ వాయిస్ సెషన్ సమయ పరిమితి ముగిసింది. మరిన్ని ప్రశ్నల కోసం దయచేసి కొత్త సెషన్ ప్రారంభించండి.",
  "mr-IN": "या व्हॉइस सत्राची वेळ संपली आहे. अधिक प्रश्नांसाठी कृपया नवीन सत्र सुरू करा.",
  "gu-IN": "આ વૉઇસ સત્રની સમયમર્યાਦਾ પૂરી થઈ ગઈ છે. વધુ પ્રશ્નો માટે કૃપા કરીને નવું સત્ર શરૂ કરો.",
  "kn-IN":
    "ಈ ಧ್ವನಿ ಅಧಿವೇಶನದ ಸಮಯ ಮಿತಿ ಮುಗಿದಿದೆ. ಹೆಚ್ಚಿನ ಪ್ರಶ್ನೆಗಳಿಗಾಗಿ ದಯವಿಟ್ಟು ಹೊಸ ಅಧಿವೇಶನ ಪ್ರಾರಂಭಿಸಿ.",
  "ml-IN": "ഈ വോയ്സ് സെഷന്റെ സമയപരിധി കഴിഞ്ഞു. കൂടുതൽ ചോദ്യങ്ങൾക്ക് പുതിയ സെഷൻ തുടങ്ങുക.",
};

function safeLocale(locale?: string): VoiceLocale {
  return isVoiceLocale(locale) ? locale : "en-IN";
}

export function disclaimerFor(locale?: string): string {
  return DISCLAIMERS[safeLocale(locale)];
}

export function emergencyFor(locale?: string): string {
  return EMERGENCY_ANSWERS[safeLocale(locale)];
}

export function refusalFor(locale?: string): string {
  return REFUSAL_ANSWERS[safeLocale(locale)];
}

export function dosingGuardFor(locale?: string): string {
  return DOSING_GUARD_ANSWERS[safeLocale(locale)];
}

export function emptyAnswerFor(locale?: string): string {
  return EMPTY_ANSWERS[safeLocale(locale)];
}

export function notInRecordFor(locale?: string): string {
  return NOT_IN_RECORD_ANSWERS[safeLocale(locale)];
}

export function clinicianDiscussionFor(locale?: string): string {
  return CLINICIAN_DISCUSSION_CUE[safeLocale(locale)];
}

export function sessionExpiredFor(locale?: string): string {
  return SESSION_EXPIRED[safeLocale(locale)];
}

export function repeatFor(locale: VoiceLocale): string {
  return REPEATS[safeLocale(locale)];
}

export function confirmationFor(locale: VoiceLocale, heard: string): string {
  const clipped = heard.replace(/\s+/g, " ").trim().slice(0, 240);
  const confirmations: Record<VoiceLocale, string> = {
    "en-IN": `I heard: "${clipped}". Is that what you meant?`,
    "hi-IN": `मैंने यह सुना: "${clipped}"। क्या आप यही कहना चाहते थे?`,
    "pa-IN": `ਮੈਂ ਇਹ ਸੁਣਿਆ: "${clipped}"। ਕੀ ਤੁਸੀਂ ਇਹੀ ਕਹਿਣਾ ਚਾਹੁੰਦੇ ਸੀ?`,
    "bn-IN": `আমি এটি শুনেছি: "${clipped}"। আপনি কি এটাই বলতে চেয়েছিলেন?`,
    "ta-IN": `நான் இதைக் கேட்டேன்: "${clipped}". நீங்கள் இதைத்தான் சொல்ல விரும்பினீர்களா?`,
    "te-IN": `నేను ఇది విన్నాను: "${clipped}". మీరు ఇదే చెప్పాలనుకున్నారా?`,
    "mr-IN": `मी हे ऐकले: "${clipped}". तुम्ही हेच सांगायचे होते का?`,
    "gu-IN": `મેં આ સાંભળ્યું: "${clipped}". શું તમે આ જ કહેવા માંગતા હતા?`,
    "kn-IN": `ನಾನು ಇದನ್ನು ಕೇಳಿದೆ: "${clipped}". ನೀವು ಇದನ್ನೇ ಹೇಳಲು ಬಯಸಿದ್ದೀರಾ?`,
    "ml-IN": `ഞാൻ ഇത് കേട്ടു: "${clipped}". നിങ്ങൾ ഇതുതന്നെയാണോ പറയാൻ ഉദ്ദേശിച്ചത്?`,
  };
  return confirmations[safeLocale(locale)];
}

export function greetingFor(locale: VoiceLocale, displayName?: string): string {
  const name = displayName ? ` ${displayName}` : "";
  const greetings: Record<VoiceLocale, string> = {
    "en-IN": `Hello${name}. I'm MediClarity's AI voice assistant. What would you like to discuss?`,
    "hi-IN": `नमस्ते${name}। मैं MediClarity की AI वॉइस सहायक हूँ। आप किस बारे में बात करना चाहेंगे?`,
    "pa-IN": `ਸਤ ਸ੍ਰੀ ਅਕਾਲ${name}। ਮੈਂ MediClarity ਦੀ AI ਵੌਇਸ ਸਹਾਇਕ ਹਾਂ। ਤੁਸੀਂ ਕਿਸ ਬਾਰੇ ਗੱਲ ਕਰਨਾ ਚਾਹੋਗੇ?`,
    "bn-IN": `নমস্কার${name}। আমি MediClarity-এর AI ভয়েস সহকারী। আপনি কী নিয়ে কথা বলতে চান?`,
    "ta-IN": `வணக்கம்${name}. நான் MediClarity AI குரல் உதவியாளர். நீங்கள் எதைப் பற்றி பேச விரும்புகிறீர்கள்?`,
    "te-IN": `నమస్కారం${name}. నేను MediClarity AI వాయిస్ సహాయకురాలిని. మీరు దేని గురించి మాట్లాడాలనుకుంటున్నారు?`,
    "mr-IN": `नमस्कार${name}. मी MediClarity ची AI व्हॉइस सहाय्यक आहे. तुम्हाला कशाबद्दल बोलायचे आहे?`,
    "gu-IN": `નમસ્તે${name}. હું MediClarity AI વૉઇસ સહાયક છું. તમે શેના વિશે વાત કરવા માંગો છો?`,
    "kn-IN": `ನಮಸ್ಕಾರ${name}. ನಾನು MediClarity AI ಧ್ವನಿ ಸಹಾಯಕ. ನೀವು ಯಾವುದರ ಬಗ್ಗೆ ಮಾತನಾಡಲು ಬಯಸುತ್ತೀರಿ?`,
    "ml-IN": `നമസ്കാരം${name}. ഞാൻ MediClarity AI വോയ്സ് അസിസ്റ്റന്റാണ്. നിങ്ങൾ എന്തിനെക്കുറിച്ചാണ് സംസാരിക്കാൻ ആഗ്രഹിക്കുന്നത്?`,
  };
  return greetings[safeLocale(locale)];
}

const CONFIRM_YES_RE =
  /^(?:yes|yeah|yep|yup|correct|right|exactly|that'?s right|that is right|sure|please do|go ahead|affirmative|haan|ha|han|ji|ji haan|ji ha|sahi|bilkul|theek hai|हाँ|हां|जी|जी हाँ|सही|सही है|बिल्कुल|ठीक है|ਹਾਂ|ਜੀ|ਸਹੀ|হ্যাঁ|জি|সঠিক|ஆம்|சரி|అవును|సరి|होय|बरोबर|હા|બરાબર|ಹೌದು|ಸರಿ|അതെ|ശരി)[.!?,।\s]*$/iu;

const CONFIRM_NO_ONLY_RE =
  /^(?:no|nope|nah|wrong|incorrect|not that|cancel|never mind|nevermind|nahi|nahin|galat|नहीं|नही|गलत|ਨਾ|ਨਹੀਂ|না|ভুল|இல்லை|தவறு|కాదు|తప్పు|नाही|चुकीचे|ના|ખોટું|ಇಲ್ಲ|ತಪ್ಪು|അല്ല|തെറ്റ്)[.!?,।\s]*$/iu;

const CONFIRM_NO_PREFIX_RE =
  /^(?:no|nope|nah|wrong|not that|nahi|nahin|नहीं|गलत|ਨਾ|ਨਹੀਂ|না|இல்லை|కాదు|नाही|ના|ಇಲ್ಲ|അല്ല)[,!.\s]+(.+)$/iu;

const REPEAT_REQUEST_RE =
  /^(?:please\s+)?(?:repeat(?:\s+(?:that|it|again))?(?:\s+please)?|say\s+(?:that|it)\s+again(?:\s+please)?|come\s+again|once\s+more|pardon(?:\s+me)?|didn'?t\s+(?:hear|catch)\s+(?:that|you)|can\s+you\s+repeat(?:\s+that)?(?:\s+please)?|could\s+you\s+repeat(?:\s+that)?(?:\s+please)?|phir\s+se\s+bolo|dobara\s+(?:bolo|kaho|batao)|फिर\s+से\s+(?:बोलो|बोलिए|कहो)|दोबारा\s+(?:बोलो|बोलिए|कहो|बताओ)|ਦੁਬਾਰਾ\s+ਕਹੋ|আবার\s+বলুন|மீண்டும்\s+சொல்லுங்கள்|మళ్లీ\s+చెప్పండి|पुन्हा\s+सांगा|ફરી\s+કહો|ಮತ್ತೆ\s+ಹೇಳಿ|വീണ്ടും\s+പറയൂ)[.!?,।\s]*$/iu;

export type TurnControlIntent =
  | { kind: "confirm_yes" }
  | { kind: "confirm_no"; correction?: string }
  | { kind: "repeat" }
  | { kind: "none" };

/**
 * Deterministic detection of short turn-control utterances ("yes", "no, I meant
 * HbA1c", "repeat that") so confirmation loops and replay work reliably in 1 turn
 * across English, Hindi, Hinglish, and supported Indic languages.
 */
export function detectTurnControlIntent(
  transcript: string,
  awaitingConfirmation = false,
): TurnControlIntent {
  const cleaned = transcript.replace(/\s+/g, " ").trim();
  if (!cleaned) return { kind: "none" };
  if (REPEAT_REQUEST_RE.test(cleaned)) return { kind: "repeat" };
  if (awaitingConfirmation) {
    if (CONFIRM_YES_RE.test(cleaned)) return { kind: "confirm_yes" };
    if (CONFIRM_NO_ONLY_RE.test(cleaned)) return { kind: "confirm_no" };
    const correctionMatch = cleaned.match(CONFIRM_NO_PREFIX_RE);
    const correction = correctionMatch?.[1]?.trim();
    if (correction && correction.length >= 2) return { kind: "confirm_no", correction };
  }
  return { kind: "none" };
}

export function allDisclaimerMarkers(): string[] {
  return Object.values(DISCLAIMERS);
}
