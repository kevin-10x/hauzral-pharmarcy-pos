import { GoogleGenAI } from '@google/genai';
import { all, json, authenticate } from '../utils/d1.js';

let kenyanMedicinesCache = null;
async function loadKnowledgeBase() {
  if (kenyanMedicinesCache) return kenyanMedicinesCache;
  try {
    const mod = await import('../data/kenyan-medicines.js');
    kenyanMedicinesCache = mod.kenyanMedicines || [];
  } catch {
    kenyanMedicinesCache = [];
  }
  return kenyanMedicinesCache;
}

async function findMedicineInfo(name) {
  const medicines = await loadKnowledgeBase();
  const lowerName = name.toLowerCase();
  return medicines.filter(
    (med) =>
      (med.brand_name && med.brand_name.toLowerCase().includes(lowerName)) ||
      (med.generic_name && med.generic_name.toLowerCase().includes(lowerName)) ||
      (med.category && med.category.toLowerCase().includes(lowerName))
  );
}

function getAiClient(env) {
  const apiKey = env?.GEMINI_API_KEY || (typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : undefined);
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function runLocalInteractionChecks(drugNames) {
  const lowerDrugs = drugNames.map((d) => d.toLowerCase());
  const alerts = [];

  const nsaids = ['diclofenac', 'ibuprofen', 'naproxen', 'mefenamic', 'meloxicam', 'ketoprofen', 'celecoxib', 'piroxicam', 'aspirin'];
  const anticoagulants = ['warfarin', 'heparin', 'rivaroxaban', 'apixaban', 'enoxaparin'];
  const aceArb = ['lisinopril', 'enalapril', 'captopril', 'losartan', 'telmisartan', 'valsartan'];
  const kSparing = ['spironolactone', 'amiloride', 'triamterene'];
  const macrolides = ['clarithromycin', 'erythromycin', 'azithromycin'];
  const statins = ['simvastatin', 'atorvastatin', 'rosuvastatin'];

  const matchedNsaids = drugNames.filter((_, i) => nsaids.some((k) => lowerDrugs[i].includes(k)));
  const matchedAnticoag = drugNames.filter((_, i) => anticoagulants.some((k) => lowerDrugs[i].includes(k)));
  const matchedAce = drugNames.filter((_, i) => aceArb.some((k) => lowerDrugs[i].includes(k)));
  const matchedK = drugNames.filter((_, i) => kSparing.some((k) => lowerDrugs[i].includes(k)));
  const matchedMacrolide = drugNames.filter((_, i) => macrolides.some((k) => lowerDrugs[i].includes(k)));
  const matchedStatin = drugNames.filter((_, i) => statins.some((k) => lowerDrugs[i].includes(k)));

  if (matchedNsaids.length > 0 && matchedAnticoag.length > 0) {
    alerts.push({
      severity: 'severe',
      drugs: [...matchedNsaids, ...matchedAnticoag],
      description: 'Combining an NSAID with an anticoagulant significantly increases major gastrointestinal and systemic bleeding risk.',
      recommendation: 'Consult the prescriber immediately. Consider Paracetamol for pain/fever where appropriate.',
    });
  }

  if (matchedNsaids.length > 1) {
    alerts.push({
      severity: 'moderate',
      drugs: matchedNsaids,
      description: 'Duplicate NSAID therapy does not improve pain relief and increases ulcer and kidney toxicity risk.',
      recommendation: 'Dispense a single NSAID unless specifically authorized by the prescriber.',
    });
  }

  if (matchedAce.length > 0 && matchedK.length > 0) {
    alerts.push({
      severity: 'moderate',
      drugs: [...matchedAce, ...matchedK],
      description: 'Concomitant use may cause dangerous elevation in blood potassium levels (hyperkalemia).',
      recommendation: 'Advise patient to monitor serum electrolytes and confirm prescriber approval.',
    });
  }

  if (matchedMacrolide.length > 0 && matchedStatin.length > 0) {
    alerts.push({
      severity: 'moderate',
      drugs: [...matchedMacrolide, ...matchedStatin],
      description: 'Certain macrolides inhibit statin metabolism and increase risk of muscle injury (rhabdomyolysis).',
      recommendation: 'Consider temporarily holding the statin or selecting an alternative antibiotic after prescriber review.',
    });
  }

  if (lowerDrugs.some((d) => d.includes('ciprofloxacin')) && lowerDrugs.some((d) => d.includes('antacid') || d.includes('calcium') || d.includes('iron') || d.includes('zinc') || d.includes('magnesium'))) {
    alerts.push({
      severity: 'minor',
      drugs: ['Ciprofloxacin', 'Mineral / Antacid'],
      description: 'Multivalent cations reduce absorption of fluoroquinolone antibiotics.',
      recommendation: 'Advise separating doses by at least 2 hours before or 6 hours after antacids/supplements.',
    });
  }

  if (lowerDrugs.some((d) => d.includes('metronidazole')) && lowerDrugs.some((d) => d.includes('alcohol'))) {
    alerts.push({
      severity: 'severe',
      drugs: ['Metronidazole', 'Alcohol'],
      description: 'Severe disulfiram-like reaction (nausea, vomiting, flushing, tachycardia).',
      recommendation: 'Avoid alcohol completely during treatment and for 48 hours after the final dose.',
    });
  }

  return alerts;
}

export async function aiRoutes(request, env, path, db) {
  const authUser = await authenticate(request, env);
  if (!authUser) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';

  // 1. CHAT ENDPOINT (Gemini Interactions API)
  if (method === 'POST' && segment === 'chat') {
    const body = await request.json().catch(() => ({}));
    const { message } = body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      return json({ error: 'Message is required' }, 400);
    }

    const ai = getAiClient(env);
    if (!ai) {
      return json({
        error: 'Gemini AI is not configured. Add GEMINI_API_KEY in Settings > Secrets to enable clinical chat responses.',
      }, 503);
    }

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: message.trim(),
        system_instruction: `You are Hauzral Clinical AI, an expert clinical pharmacy advisor for a licensed healthcare dispensary and retail pharmacy POS system.
You assist pharmacists, pharmacy technicians, cashiers, and medical practitioners with:
1. Drug-drug interactions and adverse event prevention.
2. Dosage recommendations for pediatric, geriatric, and adult patients.
3. Kenyan and international clinical protocols, Pharmacy and Poisons Board (PPB) guidelines, and standard treatment guidelines.
4. Patient counseling notes (administration timing, food interactions, common side effects).
5. Fast POS operations, FEFO stock advice, and alternative generic brand substitutions.

Keep answers concise, medically accurate, and organized with clear bullet points. When relevant, highlight caution banners with Warning or Tip labels.`,
        store: false,
      });

      const text = interaction.output_text?.trim();
      if (!text) {
        return json({ error: 'Empty response received from Gemini AI.' }, 502);
      }

      return json({
        response: text,
        type: 'ai_clinical',
        source: 'gemini-helium',
      });
    } catch (aiErr) {
      console.error('Gemini chat error:', aiErr.message);
      return json({
        error: aiErr.message || 'Failed to get response from Gemini AI.',
      }, 502);
    }
  }

  // 2. REAL-TIME DRUG INTERACTION CHECKER FOR POS CART
  if (method === 'POST' && (segment === 'interactions' || segment === 'check-interactions')) {
    const body = await request.json().catch(() => ({}));
    const { medicines, customer_allergies } = body;

    if (!medicines || !Array.isArray(medicines) || medicines.length === 0) {
      return json({ has_interactions: false, alerts: [], summary: 'Add medications to check interactions', source: 'local_rules' });
    }

    const drugNames = medicines
      .map((m) => (typeof m === 'string' ? m : [m.brand_name || m.medicine_name, m.generic_name].filter(Boolean).join(' (' ) + (m.generic_name && (m.brand_name || m.medicine_name) ? ')' : '')))
      .filter(Boolean);

    const localAlerts = runLocalInteractionChecks(drugNames);

    // Check allergy keyword overlap
    if (customer_allergies && typeof customer_allergies === 'string') {
      const lowerAllergy = customer_allergies.toLowerCase();
      const lowerDrugs = drugNames.map((d) => d.toLowerCase());
      const penicillinGroup = ['amoxicillin', 'ampicillin', 'augmentin', 'cloxacillin', 'flucloxacillin', 'penicillin', 'amoxyclav'];
      const sulfaGroup = ['septrin', 'sulfamethoxazole', 'cotrimoxazole', 'sulfadoxine', 'fansidar'];

      if (lowerAllergy.includes('penicillin')) {
        const hit = drugNames.filter((_, i) => penicillinGroup.some((p) => lowerDrugs[i].includes(p)));
        if (hit.length > 0) {
          localAlerts.unshift({
            severity: 'severe',
            drugs: hit,
            description: `Patient has a documented Penicillin allergy matching ${hit.join(', ')}.`,
            recommendation: 'Do NOT dispense without prescriber confirmation. Consider non-beta-lactam alternative.',
          });
        }
      }
      if (lowerAllergy.includes('sulfa')) {
        const hit = drugNames.filter((_, i) => sulfaGroup.some((p) => lowerDrugs[i].includes(p)));
        if (hit.length > 0) {
          localAlerts.unshift({
            severity: 'severe',
            drugs: hit,
            description: `Patient has a documented Sulfa allergy matching ${hit.join(', ')}.`,
            recommendation: 'Do NOT dispense without prescriber confirmation.',
          });
        }
      }
      if (lowerAllergy.includes('aspirin') || lowerAllergy.includes('nsaid')) {
        const hit = drugNames.filter((_, i) => ['aspirin', 'ibuprofen', 'diclofenac', 'naproxen'].some((p) => lowerDrugs[i].includes(p)));
        if (hit.length > 0) {
          localAlerts.unshift({
            severity: 'severe',
            drugs: hit,
            description: `Patient has a documented Aspirin/NSAID allergy matching ${hit.join(', ')}.`,
            recommendation: 'Avoid NSAIDs and consult the prescriber for a safe alternative such as Paracetamol.',
          });
        }
      }
    }

    const ai = getAiClient(env);
    if (ai && drugNames.length >= 2) {
      try {
        const prompt = `Assess these medications being dispensed together in a retail pharmacy: ${drugNames.join(', ')}.${
          customer_allergies ? ` Patient reported allergies: ${customer_allergies}.` : ''
        }
Identify any severe, moderate, or minor drug-drug interactions, allergy cross-reactivity, contraindications, or duplicate therapy.
Respond with JSON matching the schema.`;

        const interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: prompt,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                has_interactions: { type: 'boolean' },
                summary: { type: 'string' },
                alerts: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      severity: { type: 'string', description: 'One of severe, moderate, or minor' },
                      drugs: { type: 'array', items: { type: 'string' } },
                      description: { type: 'string' },
                      recommendation: { type: 'string' },
                    },
                    required: ['severity', 'drugs', 'description', 'recommendation'],
                  },
                },
              },
              required: ['has_interactions', 'summary', 'alerts'],
            },
          },
        });

        const parsed = JSON.parse(interaction.output_text?.trim() || '{}');
        const combinedAlerts = [...localAlerts];
        for (const aiAlert of parsed.alerts || []) {
          const isDup = combinedAlerts.some(
            (a) => a.description.toLowerCase().slice(0, 28) === (aiAlert.description || '').toLowerCase().slice(0, 28)
          );
          if (!isDup) combinedAlerts.push(aiAlert);
        }

        return json({
          has_interactions: combinedAlerts.length > 0,
          summary: combinedAlerts.length > 0
            ? (parsed.summary || `Identified ${combinedAlerts.length} potential clinical alert(s)`)
            : 'No known major interactions detected',
          alerts: combinedAlerts,
          source: 'gemini-helium',
        });
      } catch (err) {
        console.warn('Gemini interaction check error:', err.message);
        return json({
          has_interactions: localAlerts.length > 0,
          summary: localAlerts.length > 0
            ? `Identified ${localAlerts.length} potential alert(s) via clinical rule check`
            : 'No known rule-based interactions detected',
          alerts: localAlerts,
          source: 'local_rules',
          ai_error: err.message,
        });
      }
    }

    return json({
      has_interactions: localAlerts.length > 0,
      summary: localAlerts.length > 0
        ? `Identified ${localAlerts.length} potential alert(s) via clinical rule check`
        : 'No known rule-based interactions detected',
      alerts: localAlerts,
      source: 'local_rules',
      ai_note: !ai ? 'Add GEMINI_API_KEY in Settings > Secrets for expanded AI interaction screening.' : undefined,
    });
  }

  // 3. PATIENT COUNSELING SLIP GENERATOR
  if (method === 'POST' && segment === 'counseling') {
    const body = await request.json().catch(() => ({}));
    const { medicine_name, dosage, patient_name, medicines } = body;
    const targetList = Array.isArray(medicines) && medicines.length > 0
      ? medicines.join(', ')
      : `${medicine_name || 'Medication'}${dosage ? ` (${dosage})` : ''}`;

    const ai = getAiClient(env);
    if (!ai) {
      return json({
        error: 'Gemini AI is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate AI counseling slips.',
      }, 503);
    }

    try {
      const prompt = `Generate friendly, clear patient counseling notes for dispensing: ${targetList} to patient ${patient_name || 'Patient'}.
Include:
1. When and how to take it (with food/water/time of day).
2. Key precautions (driving, alcohol, sunlight, drug interactions).
3. Common side effects and when to seek medical advice.
Format as concise, easy-to-read bullet points suitable for printing on a pharmacy slip.`;

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: prompt,
        store: false,
      });

      const counseling = interaction.output_text?.trim();
      if (!counseling) {
        return json({ error: 'Empty counseling slip returned from Gemini AI.' }, 502);
      }

      return json({ counseling, source: 'gemini-helium' });
    } catch (e) {
      console.error('AI counseling generator error:', e.message);
      return json({ error: e.message || 'Failed to generate counseling slip.' }, 502);
    }
  }

  // 4. DRUG INFO SEARCH
  if (method === 'GET' && segment === 'drug-info') {
    const name = parts[1];
    if (!name) return json({ error: 'Drug name is required' }, 400);
    const decoded = decodeURIComponent(name);
    const matches = await findMedicineInfo(decoded);
    if (matches.length === 0) {
      const dbResults = await all(
        db,
        `SELECT m.*, mc.name as category_name, COALESCE(SUM(b.quantity), 0) as stock
         FROM medicines m
         LEFT JOIN medicine_categories mc ON mc.id = m.category_id
         LEFT JOIN batches b ON b.medicine_id = m.id AND b.quantity > 0
         WHERE (m.brand_name LIKE ? OR m.generic_name LIKE ?) AND m.is_active = 1
         GROUP BY m.id`,
        [`%${decoded}%`, `%${decoded}%`]
      );
      return json({ results: dbResults, source: 'database' });
    }
    return json({ results: matches, source: 'knowledge_base' });
  }

  // 5. INVENTORY FORECAST
  if (method === 'GET' && segment === 'inventory-forecast') {
    const medicines = await all(
      db,
      `SELECT m.id, m.brand_name, m.generic_name, m.default_selling_price,
              COALESCE(SUM(b.quantity), 0) as total_stock,
              (SELECT COUNT(*) FROM sales s JOIN sale_items si ON si.sale_id = s.id
               WHERE si.medicine_id = m.id AND s.status = 'completed') as sale_count,
              (SELECT COALESCE(SUM(si.quantity), 0) FROM sale_items si
               JOIN sales s ON s.id = si.sale_id
               WHERE si.medicine_id = m.id AND s.status = 'completed') as total_sold
       FROM medicines m
       LEFT JOIN batches b ON b.medicine_id = m.id AND b.quantity > 0
       WHERE m.is_active = 1
       GROUP BY m.id
       ORDER BY total_stock ASC
       LIMIT 40`
    );

    const forecasts = medicines.map((med) => {
      const avgDaily = Math.max(0.5, (med.total_sold || 0) / 14);
      const daysUntilReorder = avgDaily > 0 ? Math.max(0, med.total_stock / avgDaily) : 99;
      let status = 'ok';
      let reorder_urgency = 'low';

      if (med.total_stock <= 0) {
        status = 'out_of_stock';
        reorder_urgency = 'critical';
      } else if (med.total_stock <= 15) {
        status = 'low_stock';
        reorder_urgency = 'high';
      } else if (med.total_stock <= 30) {
        status = 'reorder_soon';
        reorder_urgency = 'medium';
      }

      return {
        medicine_id: med.id,
        medicine_name: med.brand_name,
        generic_name: med.generic_name,
        current_stock: med.total_stock,
        avg_daily_sales: avgDaily.toFixed(1),
        days_until_reorder: Math.round(daysUntilReorder),
        status,
        reorder_urgency,
        suggested_order: Math.max(20, Math.ceil(avgDaily * 30 - med.total_stock)),
      };
    });

    return json({ forecasts, generated_at: new Date().toISOString() });
  }

  return json({ error: 'Not found' }, 404);
}
