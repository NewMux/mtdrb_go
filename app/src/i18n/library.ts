/**
 * Arabic for the content that ships with the app: the exercise library and
 * the starter programmes (features/library.ts).
 *
 * Keyed by the English because the English is the data. The server seeds the
 * 66 exercises by name, a template finds its exercises by name, and a client's
 * history is attached to the row whichever language the trainer reads, so the
 * stored name never changes and only what is shown does. A name that is not
 * here is one the trainer typed, and is shown as they typed it.
 *
 * Copying a template is the exception: the programme it makes is the
 * trainer's own words from then on, so its names and notes are written in the
 * language they were reading (features/programs.ts).
 *
 * `library.test.ts` holds this to the library: nothing missing, nothing stale.
 */

import { activeLanguage } from './active';

export const libraryAr: Record<string, string> = {
  // Movement patterns
  'Squat': 'سكوات',
  'Hinge': 'ثني الورك',
  'Lunge': 'طعن',
  'Horizontal Push': 'دفع أفقي',
  'Vertical Push': 'دفع عمودي',
  'Horizontal Pull': 'سحب أفقي',
  'Vertical Pull': 'سحب عمودي',
  'Carry': 'حمل',
  'Core': 'الجذع',
  'Olympic': 'رفعات أولمبية',
  'Conditioning': 'لياقة',
  'Mobility': 'مرونة الحركة',
  'Other': 'أخرى',

  // Muscles
  'Quadriceps': 'الفخذ الأمامية',
  'Hamstrings': 'الفخذ الخلفية',
  'Glutes': 'الأرداف',
  'Erectors': 'أسفل الظهر',
  'Chest': 'الصدر',
  'Shoulders': 'الأكتاف',
  'Triceps': 'الترايسبس',
  'Back': 'الظهر',
  'Rear Delts': 'الكتف الخلفي',
  'Lats': 'الظهر العريضة',
  'Biceps': 'البايسبس',
  'Full Body': 'كامل الجسم',
  'Obliques': 'عضلات البطن الجانبية',
  'Abdominals': 'البطن',
  'Legs': 'الأرجل',
  'Hip Flexors': 'العضلات القابضة للورك',
  'Thoracic Spine': 'أعلى العمود الفقري',
  'Hips': 'الوركان',

  // Equipment
  'Barbell': 'بار',
  'Dumbbell': 'دمبل',
  'Machine': 'جهاز',
  'Bodyweight': 'وزن الجسم',
  'Kettlebell': 'كيتل بل',
  'Cable': 'كيبل',
  'Ropes': 'حبال',
  'Plyo Box': 'صندوق قفز',
  'Band': 'حزام مطاطي',

  // Exercises
  'Back Squat': 'سكوات خلفي',
  'Front Squat': 'سكوات أمامي',
  'Goblet Squat': 'سكوات الكأس',
  'Leg Press': 'ضغط الأرجل',
  'Hack Squat': 'هاك سكوات',
  'Bodyweight Squat': 'سكوات بوزن الجسم',
  'Conventional Deadlift': 'رفعة ميتة تقليدية',
  'Sumo Deadlift': 'رفعة ميتة سومو',
  'Romanian Deadlift': 'رفعة ميتة رومانية',
  'Dumbbell Romanian Deadlift': 'رفعة ميتة رومانية بالدمبل',
  'Hip Thrust': 'دفع الورك',
  'Kettlebell Swing': 'أرجحة الكيتل بل',
  'Back Extension': 'تمديد الظهر',
  'Seated Leg Curl': 'ثني الأرجل جالسًا',
  'Walking Lunge': 'طعن مع المشي',
  'Reverse Lunge': 'طعن خلفي',
  'Bulgarian Split Squat': 'سكوات بلغاري',
  'Step Up': 'صعود الصندوق',
  'Bench Press': 'ضغط الصدر بالبار',
  'Incline Bench Press': 'ضغط الصدر المائل بالبار',
  'Dumbbell Bench Press': 'ضغط الصدر بالدمبل',
  'Machine Chest Press': 'ضغط الصدر على الجهاز',
  'Cable Fly': 'تفتيح الصدر بالكيبل',
  'Push-Up': 'تمرين الضغط',
  'Dip': 'المتوازي',
  'Overhead Press': 'ضغط الكتف بالبار',
  'Seated Dumbbell Press': 'ضغط الكتف بالدمبل جالسًا',
  'Arnold Press': 'ضغط أرنولد',
  'Lateral Raise': 'رفع جانبي',
  'Triceps Pushdown': 'دفع الترايسبس للأسفل',
  'Skull Crusher': 'تمديد الترايسبس مستلقيًا',
  'Barbell Row': 'تجديف بالبار',
  'Pendlay Row': 'تجديف بندلاي',
  'Single-Arm Dumbbell Row': 'تجديف بالدمبل بذراع واحدة',
  'Seated Cable Row': 'تجديف بالكيبل جالسًا',
  'Chest-Supported Row': 'تجديف بإسناد الصدر',
  'Face Pull': 'سحب نحو الوجه',
  'Inverted Row': 'تجديف معكوس',
  'Pull-Up': 'العقلة',
  'Chin-Up': 'العقلة بقبضة معكوسة',
  'Lat Pulldown': 'سحب علوي',
  'Straight-Arm Pulldown': 'سحب علوي بذراعين مستقيمتين',
  'Barbell Curl': 'بايسبس بالبار',
  'Dumbbell Curl': 'بايسبس بالدمبل',
  'Hammer Curl': 'بايسبس هامر',
  "Farmer's Carry": 'مشي المزارع',
  'Suitcase Carry': 'حمل الحقيبة',
  'Plank': 'بلانك',
  'Side Plank': 'بلانك جانبي',
  'Hanging Leg Raise': 'رفع الأرجل معلقًا',
  'Cable Crunch': 'كرنش بالكيبل',
  'Pallof Press': 'ضغط بالوف',
  'Dead Bug': 'ديد باغ',
  'Power Clean': 'باور كلين',
  'Hang Clean': 'هانغ كلين',
  'Push Press': 'ضغط الكتف بدفع الأرجل',
  'Snatch': 'الخطف',
  'Rowing Machine': 'جهاز التجديف',
  'Assault Bike': 'دراجة الهواء',
  'Treadmill Run': 'الجري على السير',
  'Battle Ropes': 'حبال المعركة',
  'Box Jump': 'القفز على الصندوق',
  'Couch Stretch': 'إطالة الأريكة',
  'Thoracic Rotation': 'دوران أعلى الظهر',
  '90/90 Hip Stretch': 'إطالة الورك 90/90',
  'Banded Shoulder Dislocate': 'تدوير الكتف بالحزام المطاطي',

  // Levels and goals
  'Beginner': 'مبتدئ',
  'Intermediate': 'متوسط',
  'Advanced': 'متقدم',
  'All levels': 'كل المستويات',
  'Strength': 'القوة',
  'Hypertrophy': 'بناء العضلات',
  'Fat Loss': 'خسارة الدهون',
  'General Fitness': 'لياقة عامة',
  'Return to Training': 'العودة إلى التمرين',
  'Power': 'القدرة الانفجارية',
  'Endurance': 'التحمّل',

  // Templates
  'Foundations Full Body': 'أساسيات كامل الجسم',
  'Three full-body days that teach the main movement patterns with dumbbells and machines. The first programme for almost every new client.':
    'ثلاثة أيام لكامل الجسم تعلّم أنماط الحركة الأساسية بالدمبل والأجهزة. أول برنامج لكل عميل جديد تقريبًا.',
  'Strength 5×5': 'القوة 5×5',
  'The classic linear barbell progression. Two alternating days, add load every session the last set is clean.':
    'التدرّج الخطي الكلاسيكي بالبار. يومان بالتناوب، ويزيد الوزن في كل حصة تكتمل فيها المجموعة الأخيرة بأداء سليم.',
  'Upper / Lower Hypertrophy': 'بناء العضلات: علوي / سفلي',
  'Four days, each muscle trained twice a week with a heavy and a volume day. Built for visible muscle gain.':
    'أربعة أيام، تُمرَّن فيها كل عضلة مرتين أسبوعيًا: يوم ثقيل ويوم حجم. مصمم لزيادة عضلية ملحوظة.',
  'Push · Pull · Legs': 'دفع · سحب · أرجل',
  'A three-day split run twice through the week for experienced lifters who can recover from high frequency.':
    'تقسيم من ثلاثة أيام يتكرر مرتين في الأسبوع، للمتمرسين القادرين على التعافي من كثافة التمرين.',
  'Fat-Loss Circuits': 'دوائر خسارة الدهون',
  'Strength supersets finished with conditioning intervals. Keeps muscle while the scale moves, and keeps sessions moving.':
    'مجموعات قوة مركّبة تنتهي بفترات لياقة. يحافظ على العضلات بينما ينزل الوزن، ويبقي الحصة نشطة.',
  'Glute & Lower Focus': 'تركيز على الأرداف والجزء السفلي',
  'Two lower-body days built around the hip thrust and hinge, plus one full upper day for balance.':
    'يومان للجزء السفلي حول دفع الورك وثنيه، ويوم كامل للجزء العلوي من أجل التوازن.',
  'Athletic Power': 'القدرة الرياضية',
  'Olympic lifts, jumps and heavy compounds for clients who play a sport. Speed first, strength second.':
    'رفعات أولمبية وقفز وتمارين مركبة ثقيلة للعملاء الذين يمارسون رياضة. السرعة أولًا ثم القوة.',
  'Mobility & Core Reset': 'استعادة المرونة والجذع',
  'Two short sessions for desk-bound clients: open the hips and upper back, build a stable trunk.':
    'حصتان قصيرتان لمن يعملون خلف المكاتب: فتح الوركين وأعلى الظهر، وبناء جذع ثابت.',
  'Low load, low fatigue, full range. For clients back from injury, illness or a long break — progress by feel.':
    'أوزان خفيفة وإجهاد قليل ومدى حركة كامل. للعائدين من إصابة أو مرض أو انقطاع طويل، والتدرّج بحسب الإحساس.',
  'Engine Builder': 'بناء التحمّل',
  'Three sessions for runners and rowers: easy aerobic volume, intervals at race pace, and the strength work that keeps knees and hips healthy.':
    'ثلاث حصص للعدّائين والمجدّفين: حجم هوائي سهل، وفترات بسرعة السباق، وتمارين قوة تحافظ على سلامة الركبتين والوركين.',

  // Template days
  'Day A': 'اليوم أ',
  'Day B': 'اليوم ب',
  'Day C': 'اليوم ج',
  'Workout A': 'الحصة أ',
  'Workout B': 'الحصة ب',
  'Upper — Heavy': 'علوي: ثقيل',
  'Lower — Heavy': 'سفلي: ثقيل',
  'Upper — Volume': 'علوي: حجم',
  'Lower — Volume': 'سفلي: حجم',
  'Push': 'دفع',
  'Pull': 'سحب',
  'Circuit 1': 'الدائرة 1',
  'Circuit 2': 'الدائرة 2',
  'Circuit 3': 'الدائرة 3',
  'Lower — Glute Strength': 'سفلي: قوة الأرداف',
  'Upper': 'علوي',
  'Lower — Glute Volume': 'سفلي: حجم الأرداف',
  'Lower Power': 'قدرة سفلية',
  'Upper Power': 'قدرة علوية',
  'Hips & Trunk': 'الوركان والجذع',
  'Shoulders & Upper Back': 'الأكتاف وأعلى الظهر',
  'Session 1': 'الحصة 1',
  'Session 2': 'الحصة 2',
  'Aerobic Base': 'القاعدة الهوائية',
  'Intervals': 'فترات متقطعة',
  'Strength for Runners': 'قوة للعدّائين',

  // Template notes
  'Seconds': 'بالثواني',
  'Elevate hands if needed': 'ارفع اليدين على سطح عند الحاجة',
  'Per side': 'لكل جانب',
  'Per leg': 'لكل رجل',
  'One top set after warm-ups': 'مجموعة قصوى واحدة بعد الإحماء',
  'Seconds hard, 40s easy': 'ثوانٍ بجهد عالٍ ثم 40 ث بسهولة',
  'Metres': 'بالأمتار',
  'Pause at the top': 'توقف عند القمة',
  'Full reset each rep': 'استعد من جديد قبل كل تكرار',
  'Seconds per side': 'بالثواني لكل جانب',
  'Slow, pause at the bottom': 'ببطء مع توقف في الأسفل',
  'Minutes, easy walk or jog': 'بالدقائق، مشي أو هرولة خفيفة',
  'Minutes, conversational pace': 'بالدقائق، بوتيرة تسمح بالحديث',
  'Minutes, steady': 'بالدقائق، بوتيرة ثابتة',
  'Minutes warm-up, easy': 'دقائق إحماء بسهولة',
  'Minutes at goal race pace; 5 minutes easy after the last': 'بالدقائق، بسرعة السباق المستهدفة؛ ثم 5 دقائق سهلة بعد الأخيرة',
  'Seconds hard': 'ثوانٍ بجهد عالٍ',
  'Metres, strong pace': 'بالأمتار، بوتيرة قوية',
};

/**
 * A name from the shipped library in the language on screen: "Back Squat",
 * "سكوات خلفي". Anything a trainer typed comes back untouched.
 */
export function shipped(text: string): string {
  return activeLanguage().locale === 'ar' && Object.hasOwn(libraryAr, text) ? libraryAr[text]! : text;
}

/**
 * Whether a search finds a library value, by its stored name or its Arabic:
 * plenty of coaches here type "squat" on an Arabic screen, and the reverse.
 * Spelling is folded the way people type, without hamzas or vowel marks.
 */
export function libraryMatch(text: string, term: string): boolean {
  const wanted = fold(term);
  if (fold(text).includes(wanted)) return true;
  return Object.hasOwn(libraryAr, text) && fold(libraryAr[text]!).includes(wanted);
}

/** Text as a search compares it. */
export function fold(text: string): string {
  return text.trim().toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[-_]/g, ' ');
}
