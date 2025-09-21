// Added to Github
const functions = require("firebase-functions");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { google } = require('googleapis');


// Initialize Firebase Admin SDK (중복 초기화 방지)
if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

/** ----------------- Helpers ----------------- **/
const enc = (v) => encodeURIComponent((v ?? "").toString().trim());
const s = (v) => (v === undefined || v === null || v === "" ? null : String(v)); // string or null
const b = (v) => (v === true); // boolean

// 날짜/시간을 분리된 형태로 포맷
const fmtDateTimeSeparate = (d) => {
  if (d && d.year && d.month && d.day) {
    return {
      year: d.year,
      month: d.month, 
      day: d.day,
      hour: d.hours || 0,
      minute: d.minutes || 0
    };
  }
  return null;
};

// preferred_contact_time을 Firestore map(number) 구조로 강제
const n = (x, def = 0) => {
  const num = Number(x);
  return Number.isFinite(num) ? num : def;
};
const normalizePreferredTime = (t) => {
  if (t && typeof t === "object") {
    return {
      day: n(t.day),
      hours: n(t.hours),
      minutes: n(t.minutes),
      month: n(t.month),
      nanos: n(t.nanos),
      seconds: n(t.seconds),
      year: n(t.year),
    };
  }
  return null;
};

// Calendar helper functions
async function getCalendarAuth() {
  const auth = new google.auth.GoogleAuth({
    //keyFile: './aka-requirements-bot-2ef23f909d6f.json',
    scopes: ['https://www.googleapis.com/auth/calendar']
  });
  return auth;
}

function formatCalendarDateTime(timeObj) {
  if (!timeObj) return 'Not provided';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[timeObj.month - 1] || timeObj.month;
  const day = timeObj.day;
  const year = timeObj.year;
  const hours = timeObj.hours || 10;
  const minutes = timeObj.minutes || 0;
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours === 0 ? 12 : hours > 12 ? hours - 12 : hours;
  const displayMinutes = minutes.toString().padStart(2, '0');
  return `${month} ${day}, ${year} at ${displayHours}:${displayMinutes} ${period}`;
}



/** =========================================================
 * 1) Dialogflow Webhook
 * ========================================================= */
exports.dialogflowWebhook = functions.https.onRequest(async (req, res) => {
  console.log("Webhook request received:", JSON.stringify(req.body, null, 2));
  try {
    const p = req.body?.sessionInfo?.parameters || {};

    // custom_contact_method가 있으면 preferred_contact_method를 덮어씀
    const finalContactMethod = p.custom_contact_method || p.preferred_contact_method;

    // 1) Firestore 저장
    const conversationData = {
      // ─ Primary contact info
      contactName: s(p.contact_name),           // string | null
      companyName: s(p.company_name),           // string | null
      role: s(p.role),                           // string | null
      emailAddress: s(p.email_address),         // string | null
      phoneNumber: s(p.phone_num),              // string | null
      needSecondContact: b(p.need_second_contact), // boolean
      secondContactName: s(p.second_contact_name),   // string | null
      secondContactRole: s(p.second_contact_role),   // string | null
      secondContactEmail: s(p.second_contact_email), // string | null
      secondContactPhone: s(p.second_contact_phone), // string | null
      preferredContactTime: normalizePreferredTime(p.preferred_contact_time), // map | null
      preferredContactMethod: s(finalContactMethod), // string | null (custom 우선)
      customContactMethod: s(p.custom_contact_method), // 별도 저장
    
      orgIndustry: s(p.org_industry),           // string | null
      orgWebsite: s(p.org_website),             // string | null
      
     
     

      // ─ Meta
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    };

    console.log("Saving conversation data:", conversationData);
    await db.collection("chatbot_conversations").add(conversationData);
    console.log("Data saved successfully to Firestore");

    // 2) Google Form pre-fill 링크 (분리된 날짜/시간 형태)
    const base =
      "https://docs.google.com/forms/d/e/1FAIpQLSdAN7I_NvOIw1u6qk5Z4ZIWl0Tnb4H4MxVZiNXZF5cdQZOicw/viewform?usp=pp_url";
    
    const dateTime = fmtDateTimeSeparate(p.preferred_contact_time);
    
    const formUrl =
      base +
      `&entry.393149175=${enc(p.contact_name)}` +         // Name
      `&entry.267937169=${enc(p.company_name)}` +         // Company
      `&entry.1011761216=${enc(p.role)}` +                // Role
      `&entry.2000074510=${enc(p.email_address)}` +       // Email
      `&entry.723374618=${enc(p.phone_num)}` +            // Phone
      `&entry.1766582101=${enc(p.second_contact_name)}` + // 2nd Name
      `&entry.76299973=${enc(p.second_contact_role)}` +   // 2nd Role
      `&entry.1455883042=${enc(p.second_contact_email)}` +// 2nd Email
      `&entry.264694461=${enc(p.second_contact_phone)}` + // 2nd Phone
      // 분리된 날짜/시간 필드들
      (dateTime ? 
        `&entry.811261633_year=${enc(dateTime.year)}` +
        `&entry.811261633_month=${enc(dateTime.month)}` +
        `&entry.811261633_day=${enc(dateTime.day)}` +
        `&entry.811261633_hour=${enc(dateTime.hour)}` +
        `&entry.811261633_minute=${enc(dateTime.minute)}` : '') +
      `&entry.1290384189=${enc(p.preferred_contact_method)}` +       // "other"
      `&entry.865835734=${enc(p.custom_contact_method)}` +           // Custom method ("teams")
      `&entry.454310994=${enc(p.org_industry)}` +          // Industry
      `&entry.18670503=${enc(p.org_website)}`;             // Website

    // 3) CX 응답
    return res.json({
      fulfillment_response: {
        messages: [
          {
            text: {
              text: [
                "Great! I've pre-filled your details. Please click the link below to complete the form.",
              ],
            },
          },
          {
            payload: {
              richContent: [[{ type: "button", text: "Open Requirements Form", link: formUrl }]],
            },
          },
        ],
      },
    });
  } catch (error) {
    console.error("Error in webhook:", error);
    return res.json({
      fulfillment_response: {
        messages: [{ text: { text: ["Sorry, there was an error. Please try again."] } }],
      },
    });
  }
});

/** =========================================================
 * 2) 관리자 이메일 발송 함수 
 * ========================================================= */
exports.sendEnhancedEmails = onDocumentCreated('chatbot_conversations/{documentId}', async (event) => {
  try {
    console.log('🔥 Firestore trigger activated for document:', event.params.documentId);

    // Helper function to format the datetime object
    function formatDateTime(timeObj) {
      if (!timeObj) return 'Not provided';
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const month = months[timeObj.month - 1] || timeObj.month;
      const day = timeObj.day;
      const year = timeObj.year;
      const hours = timeObj.hours || 0;
      const minutes = timeObj.minutes || 0;
      // Convert to 12-hour format
      const period = hours >= 12 ? 'PM' : 'AM';
      const displayHours = hours === 0 ? 12 : hours > 12 ? hours - 12 : hours;
      const displayMinutes = minutes.toString().padStart(2, '0');
      return `${month} ${day}, ${year} at ${displayHours}:${displayMinutes} ${period}`;
    }

    

    const conversationData = event.data.data();
    const documentId = event.params.documentId;
    
    console.log('📋 Conversation data:', JSON.stringify(conversationData, null, 2));

    // 🔥 중요: 여기에 당신의 Gmail과 앱 비밀번호를 입력하세요!
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: 'mhchoi933@gmail.com',              // 당신의 Gmail 주소
        pass: 'qbmjqqnrhywrmodc'              // 당신의 앱 비밀번호 (공백 제거)
      }
    });

    console.log('📧 Creating transporter with your Gmail...');

    // 연결 테스트
    try {
      await transporter.verify();
      console.log('✅ SMTP connection verified');
    } catch (verifyError) {
      console.error('❌ SMTP verification failed:', verifyError);
      throw verifyError;
    }

    // 1) 관리자 이메일 (당신에게)
    console.log('📬 Sending admin email...');
    const adminMailOptions = {
      from: 'mhchoi933@gmail.com',
      to: 'mhchoi933@gmail.com',                 // 당신의 이메일로 변경
      subject: '🔔 New Lead from AKA Requirements Bot - ' + (conversationData.companyName || 'Unknown Company'),
      html: `
        <h1>New Chatbot Conversation Received</h1>
        <h2>📋 PRIMARY CONTACT INFORMATION:</h2>
        <ul>
          <li><strong>Name:</strong> ${conversationData.contactName || 'Not provided'}</li>
          <li><strong>Company:</strong> ${conversationData.companyName || 'Not provided'}</li>
          <li><strong>Role:</strong> ${conversationData.role || 'Not provided'}</li>
          <li><strong>Email:</strong> ${conversationData.emailAddress || 'Not provided'}</li>
          <li><strong>Phone:</strong> ${conversationData.phoneNumber || 'Not provided'}</li>
        </ul>
        <h2>👥 SECONDARY CONTACT (if provided):</h2>
        <ul>
          <li><strong>Need Second Contact:</strong> ${conversationData.needSecondContact === true ? 'Yes' : 'No'}</li>
          <li><strong>Name:</strong> ${conversationData.secondContactName || 'Not provided'}</li>
          <li><strong>Role:</strong> ${conversationData.secondContactRole || 'Not provided'}</li>
          <li><strong>Email:</strong> ${conversationData.secondContactEmail || 'Not provided'}</li>
          <li><strong>Phone:</strong> ${conversationData.secondContactPhone || 'Not provided'}</li>
        </ul>
        <h2>🏢 ORGANIZATION DETAILS:</h2>
        <ul>
          <li><strong>Industry:</strong> ${conversationData.orgIndustry || 'Not provided'}</li>
          <li><strong>Website:</strong> ${conversationData.orgWebsite || 'Not provided'}</li>
        </ul>
        <h2>📞 CONTACT PREFERENCES:</h2>
        <ul>
          <li><strong>Preferred Contact Time:</strong> ${
            conversationData.preferredContactTime
              ? (typeof conversationData.preferredContactTime === 'object'
                ? formatDateTime(conversationData.preferredContactTime)
                : conversationData.preferredContactTime)
              : 'Not provided'
           }</li>
          <li><strong>Preferred Contact Method:</strong> ${conversationData.preferredContactMethod || 'Not provided'}</li>
          ${conversationData.customContactMethod ? 
            `<li><strong>Custom Contact Method:</strong> ${conversationData.customContactMethod}</li>` : ''}
        </ul>
        <p><strong>⏰ Conversation completed:</strong> ${new Date().toLocaleString()}</p>
        <p><strong>📄 Document ID:</strong> ${documentId}</p>
        <hr>
        <p><em>This email was automatically generated from the AKA Requirements Bot.</em></p>
      `
    };

    await transporter.sendMail(adminMailOptions);
    console.log('✅ Admin email sent successfully!');

    // 2) 고객 확인 이메일
    if (conversationData.emailAddress) {
      console.log('📬 Sending customer confirmation email to:', conversationData.emailAddress);
      const clientMailOptions = {
        from: 'mhchoi933@gmail.com',
        to: conversationData.emailAddress,
        subject: 'Thank you for contacting AKA Studio - We\'ll be in touch soon!',
        html: getClientEmailTemplate(conversationData)
      };

      await transporter.sendMail(clientMailOptions);
      console.log('✅ Client confirmation email sent successfully!');
    }

    console.log('🎉 All emails processed successfully');

    // Auto-create calendar event if preferred time is provided
    if (conversationData.preferredContactTime && conversationData.preferredContactTime.year) {
      try {
        console.log('📅 Auto-creating calendar event...');
        
        const auth = await getCalendarAuth();
        const calendar = google.calendar({ version: 'v3', auth });
        
        const preferredTime = conversationData.preferredContactTime;
        const eventDate = new Date(
          preferredTime.year,
          preferredTime.month - 1,
          preferredTime.day,
          preferredTime.hours || 10,
          preferredTime.minutes || 0
        );
        
        const endDate = new Date(eventDate.getTime() + 60 * 60 * 1000);
        
        const event = {
          summary: `Consultation - ${conversationData.companyName || conversationData.contactName}`,
          description: `Client Consultation Call\n\nContact: ${conversationData.contactName}\nCompany: ${conversationData.companyName}\nEmail: ${conversationData.emailAddress}\nPhone: ${conversationData.phoneNumber}\n\nDocument ID: ${documentId}`,
          start: { dateTime: eventDate.toISOString(), timeZone: 'Australia/Brisbane' },
          end: { dateTime: endDate.toISOString(), timeZone: 'Australia/Brisbane' },
          
          reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 24 * 60 }] }
        };
        
        const calendarResponse = await calendar.events.insert({
          calendarId: 'patrick.griffith455@gmail.com',
          resource: event,
          
        });
        
        await db.collection('chatbot_conversations').doc(documentId).update({
          calendarEventId: calendarResponse.data.id,
          calendarEventLink: calendarResponse.data.htmlLink,
          calendarEventCreated: admin.firestore.FieldValue.serverTimestamp()
        });
        
        console.log('✅ Calendar event auto-created:', calendarResponse.data.htmlLink);
        
      } catch (calendarError) {
        console.error('❌ Auto calendar creation failed:', calendarError);
      }
    }


  } catch (error) {
    console.error('❌ Email error:', error);
    console.error('Error details:', {
      message: error.message,
      code: error.code,
      stack: error.stack
    });
  }
});

// Client Email Template 
function getClientEmailTemplate(data) {
  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333;">
      <div style="text-align: center; padding: 30px; background-color: #f8f9fa; border-bottom: 3px solid #007bff;">
        <h1 style="color: #007bff; margin: 0; font-size: 28px;">AKA Studio</h1>
        <p style="color: #666; margin: 10px 0 0 0;">Requirements & Consultation Services</p>
      </div>
      
      <div style="padding: 40px 30px; background-color: white;">
        <h2 style="color: #333; margin-bottom: 20px;">Thank you, ${data.contactName || 'Valued Client'}!</h2>
        
        <p style="font-size: 16px; line-height: 1.6; margin-bottom: 20px;">
          We've received your consultation request and will be in touch within 24-48 hours to schedule your consultation.
        </p>
        
        <div style="background-color: #f8f9fa; padding: 25px; border-radius: 8px; margin: 25px 0; border-left: 4px solid #007bff;">
          <h3 style="color: #333; margin-top: 0; margin-bottom: 15px;">Confirmation - Your Submission:</h3>
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #555;">Company:</td>
              <td style="padding: 8px 0; color: #333;">${data.companyName || 'Not provided'}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #555;">Industry:</td>
              <td style="padding: 8px 0; color: #333;">${data.orgIndustry || 'Not specified'}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #555;">Contact Method:</td>
              <td style="padding: 8px 0; color: #333;">${data.preferredContactMethod || 'Not specified'}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-weight: bold; color: #555;">Submitted:</td>
              <td style="padding: 8px 0; color: #333;">${new Date().toLocaleDateString()}</td>
            </tr>
          </table>
        </div>

        <div style="background-color: #e7f3ff; padding: 20px; border-radius: 8px; margin: 25px 0;">
          <h3 style="color: #0056b3; margin-top: 0;">Next Steps</h3>
          <ul style="color: #333; line-height: 1.6; margin: 10px 0; padding-left: 20px;">
            <li><strong>Review:</strong> Our team will review your requirements</li>
            <li><strong>Schedule:</strong> We'll contact you to arrange a suitable consultation time</li>
            <li><strong>Consultation:</strong> Discuss your project needs and our recommendations</li>
          </ul>
        </div>

        <p style="color: #666; font-size: 14px; margin-top: 30px; text-align: center; border-top: 1px solid #eee; padding-top: 20px;">
          Questions? Reply to this email anytime.<br>
          <strong>AKA Studio Team</strong>
        </p>
      </div>
    </div>
  `;
}

/** =========================================================
 * GOOGLE CALENDAR FUNCTIONS
 * ========================================================= */

exports.createCalendarEvent = functions.https.onRequest(async (req, res) => {
  // Enable CORS
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST');
  res.set('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    const { documentId } = req.body;
    
    if (!documentId) {
      return res.status(400).json({ error: 'Document ID required' });
    }

    console.log('Creating calendar event for document:', documentId);

    // Get conversation data from Firestore
    const doc = await db.collection('chatbot_conversations').doc(documentId).get();
    if (!doc.exists) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const data = doc.data();
    const preferredTime = data.preferredContactTime;

    if (!preferredTime || !preferredTime.year) {
      return res.status(400).json({ error: 'No valid preferred contact time found' });
    }

    // Set up Google Calendar
    const auth = await getCalendarAuth();
    const calendar = google.calendar({ version: 'v3', auth });

    // Convert Firestore timestamp to Date
    const eventDate = new Date(
      preferredTime.year,
      preferredTime.month - 1, // Month is 0-indexed in JavaScript
      preferredTime.day,
      preferredTime.hours || 10, // Default to 10 AM if no time specified
      preferredTime.minutes || 0
    );

    const endDate = new Date(eventDate.getTime() + 60 * 60 * 1000); // 1 hour later

    // Create the calendar event
    const event = {
      summary: `Consultation - ${data.companyName || data.contactName}`,
      description: `
Client Consultation Call

Contact: ${data.contactName}
Company: ${data.companyName || 'N/A'}
Email: ${data.emailAddress}
Phone: ${data.phoneNumber || 'N/A'}
Role: ${data.role || 'N/A'}
Industry: ${data.orgIndustry || 'N/A'}
Website: ${data.orgWebsite || 'N/A'}

Preferred Contact Method: ${data.preferredContactMethod || 'N/A'}

Document ID: ${documentId}
      `,
      start: {
        dateTime: eventDate.toISOString(),
        timeZone: 'Australia/Brisbane',
      },
      end: {
        dateTime: endDate.toISOString(),
        timeZone: 'Australia/Brisbane',
      },
      attendees: [
        { email: data.emailAddress, responseStatus: 'needsAction' }
      ],
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'email', minutes: 24 * 60 }, // 1 day before
          { method: 'popup', minutes: 15 }, // 15 minutes before
        ],
      },
    };

    console.log('Creating event for:', formatCalendarDateTime(preferredTime));

    const calendarResponse = await calendar.events.insert({
      calendarId: 'patrick.griffith455@gmail.com',
      resource: event,
      sendUpdates: 'all',
    });

    // Update Firestore with calendar event info
    await db.collection('chatbot_conversations').doc(documentId).update({
      calendarEventId: calendarResponse.data.id,
      calendarEventLink: calendarResponse.data.htmlLink,
      calendarEventCreated: admin.firestore.FieldValue.serverTimestamp(),
      calendarEventStatus: 'created'
    });

    console.log('Calendar event created successfully:', calendarResponse.data.htmlLink);

    res.json({
      success: true,
      eventId: calendarResponse.data.id,
      eventLink: calendarResponse.data.htmlLink,
      eventDate: formatCalendarDateTime(preferredTime),
      attendees: event.attendees,
      message: 'Calendar event created and invitation sent!'
    });

  } catch (error) {
    console.error('Calendar event creation failed:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message,
      details: error.stack 
    });
  }
});

exports.checkAvailability = functions.https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST');
  res.set('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    const { date, duration = 60 } = req.body;
    
    if (!date) {
      return res.status(400).json({ error: 'Date required (YYYY-MM-DD format)' });
    }

    console.log('Checking availability for:', date);

    const auth = await getCalendarAuth();
    const calendar = google.calendar({ version: 'v3', auth });

    const timeMin = new Date(`${date}T00:00:00`).toISOString();
    const timeMax = new Date(`${date}T23:59:59`).toISOString();

    const response = await calendar.events.list({
      calendarId: 'patrick.griffith455@gmail.com',
      timeMin,
      timeMax,
      singleEvents: true,
      orderBy: 'startTime',
    });

    const existingEvents = response.data.items || [];
    const businessStart = 9;
    const businessEnd = 17;
    const availableSlots = [];
    
    for (let hour = businessStart; hour < businessEnd; hour++) {
      for (let minute = 0; minute < 60; minute += 30) {
        if (hour === businessEnd - 1 && minute > 0) break;
        
        const slotStart = new Date(`${date}T${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}:00`);
        const slotEnd = new Date(slotStart.getTime() + duration * 60 * 1000);
        
        const hasConflict = existingEvents.some(event => {
          const eventStart = new Date(event.start.dateTime || event.start.date);
          const eventEnd = new Date(event.end.dateTime || event.end.date);
          return (slotStart < eventEnd && slotEnd > eventStart);
        });
        
        if (!hasConflict) {
          availableSlots.push({
            start: slotStart.toISOString(),
            end: slotEnd.toISOString(),
            displayTime: `${hour}:${minute.toString().padStart(2, '0')}`,
            duration: duration
          });
        }
      }
    }

    res.json({
      success: true,
      date,
      requestedDuration: duration,
      availableSlots,
      existingEventsCount: existingEvents.length,
      message: `Found ${availableSlots.length} available slots on ${date}`
    });

  } catch (error) {
    console.error('Availability check failed:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

exports.listRecentConversations = functions.https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET');
  res.set('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  try {
    const limit = parseInt(req.query.limit) || 10;
    
    const snapshot = await db.collection('chatbot_conversations')
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();

    const conversations = [];
    snapshot.forEach(doc => {
      const data = doc.data();
      conversations.push({
        id: doc.id,
        contactName: data.contactName,
        companyName: data.companyName,
        emailAddress: data.emailAddress,
        preferredContactTime: data.preferredContactTime,
        hasCalendarEvent: !!data.calendarEventId,
        calendarEventLink: data.calendarEventLink,
        timestamp: data.timestamp
      });
    });

    res.json({
      success: true,
      conversations,
      count: conversations.length,
      message: `Retrieved ${conversations.length} recent conversations`
    });

  } catch (error) {
    console.error('Failed to list conversations:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});
