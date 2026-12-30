(function () {
  'use strict';

  const STR = {
    en: {
      errRequired: 'Required',
      personalInfoHeading: 'Applicant Information',
      identityVerificationHeading: 'Identity Verification',
      fPhoneHint: 'Used for application-related contact and status updates.',
      managedBy: 'Managed by',
      feeCoordBadge: 'Application Fee Coordination',
      uploadOptional: '(Optional Now — Upload Here or Later in Portal)',
      trustLine: 'Application data is encrypted in transit via HTTPS; only the last 4 digits of SSN are collected (never full 9-digit SSNs).',
      submitDisclaimer: 'By submitting, you authorize Choice Properties to process this portion of the application in accordance with its Privacy Policy and Terms of Service.',
      immediateNextSteps: 'Immediate Next Steps',
      succStep1Title: 'Household Portion Recorded',
      succStep2Title: 'Screening Review (24–48 Hours)',
      succStep2Desc: 'Once application fee coordination and household authorizations are complete, screening begins right away.',
      succStep3Title: 'Watch Your Inbox & Track Anytime',
      roleTitles: {
        co_applicant: 'Co-Applicant Application',
        guarantor: 'Guarantor Participation',
        co_signer: 'Co-Signer Participation',
      },
      skip: 'Skip to main content',
      confidentialStamp: 'CONFIDENTIAL & SECURE',
      trustIndicator: 'Your information is encrypted and protected',
      timeEstimate: 'Estimated time: 5-8 minutes',
      loadingTitle: 'Verifying your private application link…',
      loadingSub: 'Please wait a moment while we retrieve your household application details.',
      goPortal: 'Go to Resident Portal →',
      needFresh: 'Need a fresh link? Ask the primary applicant or reach out online.',
      successTitle: 'Your Portion Is Complete',
      successTitleMethodA: 'Screening Consent Confirmed',
      successSub: 'Thank you! Your information and authorization have been recorded for application',
      successSubMethodA: 'Thank you! Your authorization has been recorded for application',
      copyRef: 'Copy ID',
      copiedRef: 'Copied!',
      inboxTip: 'Can\'t find our email? Check your Spam or Junk folder and mark it <strong>Not spam</strong> so status and lease updates arrive smoothly.',
      signInPortal: 'Open Resident Portal',
      questionsLine: 'Need help?',
      textUsNow: 'Text Us Now',
      contactUs: 'Contact Support',
      lblName: 'Applicant',
      lblEmail: 'Email',
      lblProperty: 'Applying for',
      lblPrimary: 'Primary Applicant',
      lblAppId: 'Reference',
      lblExpires: 'Expires',
      formTitleMethodA: 'Review the details submitted for your screening and sign your authorization below.',
      formTitleMethodB: 'Verify your details, attach supporting documents if helpful, and sign your screening consent below.',
      formSubMethodA: 'Review the details submitted for your screening and confirm authorization below.',
      formSubMethodB: 'Verify your details, attach supporting documents if helpful, and sign your screening consent below.',
      stepLabel1: 'Identity & Info',
      stepLabel2: 'Residency & Disclosures',
      stepLabel2Supporter: 'Housing Details',
      stepLabel3: 'Employment & Income',
      stepLabel4: 'Documents, Review & Submit',
      stepTitles: [
        'Identity & Personal Info',
        'Residency & Disclosures',
        'Employment, Income & References',
        'Documents, Review & Consent',
      ],
      stepTitlesSupporter: [
        'Identity & Personal Info',
        'Residential Address & Housing',
        'Employment, Income & References',
        'Documents, Review & Consent',
      ],
      howItWorks: 'Application Process Overview',
      ovStep1Title: '1. Your Details',
      ovStep1Desc: 'Complete your personal, residential, and income sections privately.',
      ovStep2Title: '2. Household Synced',
      ovStep2Desc: 'Your private entries link directly to the primary household file without duplicates.',
      ovStep3Title: '3. Review (24–48 hrs)',
      ovStep3Desc: 'Screening starts once household members consent and fee coordination is settled.',
      step1Heading: 'Personal & Identity Details',
      step2Heading: 'Residency History & Disclosures',
      step2HeadingSupporter: 'Current Residential Details',
      step3Heading: 'Employment, Income & References',
      step4Heading: 'Documents, Review & Authorization',
      step4Sub: 'Verify your details, attach supporting documents if helpful, and sign your screening consent below.',
      requiredField: 'Required field',
      privacyNoteShort: 'Encrypted & never shared with other household members',
      roleLabels: {
        co_applicant: 'Co-Applicant (Occupying Adult)',
        guarantor: 'Guarantor (Financial Support)',
        co_signer: 'Co-Signer',
      },
      roleBanners: {
        co_applicant: 'You are applying as an adult co-applicant who will reside in the home. Complete each step below privately to attach your details to this household application.',
        guarantor: 'You are participating as a non-occupying Guarantor providing financial support for this household. We only collect your residential address, housing status, income, and screening consent—no tenant-occupancy questions are required.',
        co_signer: 'You are participating as a Co-Signer for this household application. Complete your residential address, housing status, income, and screening authorization below.',
      },
      methodATitle: 'Details Submitted On Your Behalf',
      methodASub: 'The primary applicant provided your initial profile details below. Review them before authorizing screening.',
      reviewHeading: 'Review Your Entered Details',
      summaryGroup1: 'Personal & Identity Info',
      summaryGroup2: 'Residency & Disclosures',
      summaryGroup3: 'Employment & Income',
      summarySubmitted: 'Applicant Profile Details',
      summaryEdit: 'Edit',
      fFirstName: 'First Name',
      fLastName: 'Last Name',
      fPhone: 'Phone Number',
      fDob: 'Date of Birth (18+)',
      fDobHint: 'Must be at least 18 years of age.',
      fSsnMode: 'Select Verification Method',
      ssnModeLast4: 'Last 4 Digits of SSN (Recommended)',
      ssnModeLast4Desc: 'Enter only the last 4 digits of your Social Security Number (XXXX) for identity verification.',
      ssnModeAlt: 'Alternative Verification (No SSN)',
      ssnModeAltDesc: 'Use ITIN, Passport, Driver\'s License, or Visa documentation instead of an SSN.',
      fSsn: 'Social Security Number (Last 4 Digits)',
      fSsnLast4: 'Social Security Number (Last 4 Digits)',
      fSsnHint: 'Last 4 digits only (XXXX) — never stored in browser or server drafts',
      fSsnHintLast4: 'Last 4 digits only (XXXX) — never stored in browser or server drafts',
      fIdType: 'Government ID Type (Optional)',
      fIdTypeReq: 'Government ID Type',
      fIdNum: 'Government ID Number (Optional)',
      fIdNumReq: 'Government ID Number',
      fAddress: 'Current Address',
      fHousingStatus: 'Current Housing Status',
      optSelectHousing: 'Select status...',
      optHousingRent: 'Rent',
      optHousingOwn: 'Own (No Mortgage)',
      optHousingMortgage: 'Own (With Mortgage)',
      optHousingFamily: 'Living with Family / Friends',
      optHousingFirstTime: 'First-Time Renter (No Prior Rental History)',
      optHousingOther: 'Other',
      fPrevHousingStatus: 'Previous Housing Status',
      fResDuration: 'How long at this address?',
      fCurrentRent: 'Current Rent/Mortgage Amount',
      fLandlordName: 'Current Landlord/Property Manager Name',
      fLandlordPhone: 'Landlord/Property Manager Phone',
      fReasonLeaving: 'Reason for leaving',
      togglePriorRes: 'I have lived at my current address for less than 24 months (add previous address)',
      fPriorTitle: 'Previous Residence (Less Than 24 Months at Current Address)',
      fPrevAddress: 'Previous Street Address',
      fPrevDuration: 'Time at Previous Address',
      fPrevLandlordName: 'Previous Landlord Name',
      fPrevLandlordPhone: 'Previous Landlord Phone',
      disclosuresHeading: 'Background Disclosures',
      disclosuresSub: 'Answer accurately — prior issues are reviewed individually and do not automatically disqualify you.',
      fEmpStatus: 'Employment Status',
      fEmployer: 'Employer',
      fEmployerAddress: 'Employer / Business Address (Optional)',
      fJobTitle: 'Job Title',
      fEmpStartDate: 'Start Date (Optional)',
      fEmpDuration: 'How long at this job?',
      fSupervisorName: 'Supervisor Name (Optional)',
      fSupervisorPhone: 'Supervisor Phone (Optional)',
      fMonthlyIncome: 'Gross Monthly Income ($)',
      fOtherIncome: 'Additional Monthly Income (Optional)',
      fSupportNotes: 'Financial Support Notes (Optional)',
      contactsTitle: 'Personal References & Emergency Contact (Optional)',
      contactsSub: 'Helpful if we cannot reach you directly during verification or lease coordination.',
      fRefName: 'Personal Reference Name',
      fRefPhone: 'Reference Phone',
      fRefRel: 'Relationship',
      fEmergName: 'Emergency Contact Name',
      fEmergPhone: 'Emergency Contact Phone',
      fEmergRel: 'Relationship to you',
      fEvicted: 'Have you ever been evicted or asked to vacate?',
      fBankruptcy: 'Any bankruptcy filings in the past 7 years?',
      fCriminal: 'Any felony or relevant criminal history?',
      fBankruptcyExplain: 'Bankruptcy Explanation & Discharge Status',
      fCriminalExplain: 'Criminal History Explanation & Date',
      optYes: 'Yes',
      optNo: 'No',
      docsTitle: 'Supporting Documents',
      docsSub: 'Attach photos or PDFs below to speed up screening, or submit now and upload anytime in the Resident Portal without losing your place. Accepted: PDF, JPG, PNG, WebP · Up to 10 MB per file. Stored privately via HTTPS.',
      docsSubMethodB: 'Attach photos or PDFs below to speed up screening, or submit now and upload anytime in the Resident Portal without losing your place. Accepted: PDF, JPG, PNG, WebP · Up to 10 MB per file. Stored privately via HTTPS.',
      docsSubMethodA: 'Optional: Attach supporting documents (government ID, pay stubs, or proof of financial support) to your profile now or upload anytime in the Resident Portal.',
      optBadge: 'Optional',
      attachedCount: 'attached',
      browseFile: 'Browse File',
      addMoreFile: 'Add Another',
      takePhoto: 'Take Photo',
      uploading: 'Compressing & uploading…',
      uploadOk: 'Document uploaded and attached to your profile.',
      fcraTitle: 'Authorization & Disclosure (FCRA Compliance)',
      fcraOccupantP1: 'By checking the boxes below and confirming consent, you authorize Choice Properties and its designated consumer reporting agencies to obtain and verify consumer reports, credit history, rental and eviction history, employment and income verification, and public background records in connection with your rental application.',
      fcraSupporterP1: 'By checking the boxes below and confirming consent, you authorize Choice Properties and its designated consumer reporting agencies to obtain and verify consumer reports, credit history, employment and income verification, and public background records to evaluate your financial support for this rental application.',
      fcraP2: 'You certify that all information provided on your portion of the application is true, accurate, and complete. Knowingly providing false or misleading information is grounds for denial or lease termination.',
      chk1Title: '1. Identity & Application Accuracy',
      chk2Title: '2. Background & Credit Screening Consent',
      chk2Occupant: 'I authorize Choice Properties to perform credit, background, eviction, and landlord/employer reference checks for this rental application and to communicate status updates to me electronically.',
      chk2Supporter: 'I authorize Choice Properties to perform credit, background, and income/employment verification checks for my role on this rental application and to communicate status updates to me electronically.',
      btnSubmit: 'Confirm Screening Consent',
      btnSubmitMethodA: 'Confirm Screening Consent',
      btnSubmitMethodB: 'Submit My Details & Confirm Consent',
      submitting: 'Submitting & Recording Consent…',
      btnPrev: 'Back',
      btnNext: 'Continue',
      reappTitle: 'Reapplication Protection',
      reappText: 'If your household application is not approved after payment (or withdrawn before review begins), you receive 2 reusable application credits valid for 30 days (max 2 active).',
      creditPolicy: 'Credit Policy',
      holdPolicy: 'Holding Deposit Policy',
      appPolicy: 'Rental Application Policy',
      errMissingToken: 'Missing Consent Link',
      errMissingTokenDesc: 'This page requires a valid private link from your email or SMS.',
      errMissingFirstName: 'Please enter your first name.',
      errMissingLastName: 'Please enter your last name.',
      errInvalidDob: 'Please enter a valid Date of Birth (you must be at least 18 years old).',
      errMissingLast4: 'Please enter the valid last 4 digits of your Social Security Number.',
      errMissingAltId: 'Please select a Government ID Type and enter your ID Number.',
      errMissingAddress: 'Please enter your current residential address.',
      errMissingHousing: 'Please select your current housing status.',
      errMissingEmp: 'Please select your employment or income status.',
      errMissingIncome: 'Please enter your monthly gross income (enter 0 if none).',
      errMissingBankruptcyExplain: 'Please provide a brief bankruptcy explanation and discharge status.',
      errMissingCriminalExplain: 'Please provide a brief criminal history explanation and date.',
      ssnOnFilePrefix: 'SSN securely on file (•••-••-',
      show: 'Show',
      hide: 'Hide',
      summaryName: 'Full Name',
      summaryPhone: 'Phone Number',
      summaryDob: 'Date of Birth',
      summarySsn: 'Identity Verification',
      summaryAddress: 'Residential Address',
      summaryHousing: 'Housing Status',
      summaryEmp: 'Employment / Income',
      summaryMonthly: 'Monthly Gross Income',
      summaryOther: 'Additional Income',
      summaryLandlord: 'Current Landlord',
      summaryReason: 'Reason for Moving',
      summaryDocs: 'Attached Documents',
      providedOnFile: 'Encrypted on file',
    },
    es: {
      errRequired: 'Requerido',
      personalInfoHeading: 'Información del Solicitante',
      identityVerificationHeading: 'Verificación de Identidad',
      fPhoneHint: 'Se usa para contacto y actualizaciones de su solicitud.',
      managedBy: 'Administrado por',
      feeCoordBadge: 'Coordinación de Tarifa',
      uploadOptional: '(Opcional ahora — suba aquí o luego en el portal)',
      trustLine: 'Sus datos se cifran en tránsito por HTTPS; solo solicitamos los últimos 4 dígitos del SSN (nunca los 9 dígitos).',
      submitDisclaimer: 'Al enviar, autoriza a Choice Properties a procesar su parte de la solicitud conforme a la Política de Privacidad y los Términos de Servicio.',
      immediateNextSteps: 'Próximos Pasos Inmediatos',
      succStep1Title: 'Parte del Hogar Registrada',
      succStep2Title: 'Revisión de Antecedentes (24–48 Horas)',
      succStep2Desc: 'Una vez coordinada la tarifa y completadas las autorizaciones del hogar, la evaluación inicia de inmediato.',
      succStep3Title: 'Revise su Correo y Siga su Estado',
      roleTitles: {
        co_applicant: 'Solicitud de Co-Solicitante',
        guarantor: 'Participación de Garante',
        co_signer: 'Participación de Co-Firmante',
      },
      skip: 'Ir al contenido principal',
      confidentialStamp: 'CONFIDENCIAL Y SEGURO',
      trustIndicator: 'Su información está cifrada y protegida',
      timeEstimate: 'Tiempo estimado: 5-8 minutos',
      loadingTitle: 'Verificando su enlace privado…',
      loadingSub: 'Espere un momento mientras recuperamos los detalles de su solicitud.',
      goPortal: 'Ir al Portal del Residente →',
      needFresh: '¿Necesita un enlace nuevo? Pídalo al solicitante principal o contáctenos en línea.',
      successTitle: 'Su Parte Está Completa',
      successTitleMethodA: 'Consentimiento Confirmado',
      successSub: '¡Gracias! Su información y autorización han sido registradas para la solicitud',
      successSubMethodA: '¡Gracias! Su autorización ha sido registrada para la solicitud',
      copyRef: 'Copiar ID',
      copiedRef: '¡Copiado!',
      inboxTip: '¿No encuentra nuestro correo? Revise su carpeta de Spam o Correo no deseado y márquelo como <strong>No es spam</strong> para recibir actualizaciones sin problema.',
      signInPortal: 'Abrir Portal del Residente',
      questionsLine: '¿Necesita ayuda?',
      textUsNow: 'Envíenos un Texto',
      contactUs: 'Soporte',
      lblName: 'Solicitante',
      lblEmail: 'Correo Electrónico',
      lblProperty: 'Aplicando para',
      lblPrimary: 'Solicitante Principal',
      lblAppId: 'Referencia',
      lblExpires: 'Expira',
      formTitleMethodA: 'Revise los datos enviados en su nombre y firme su autorización abajo.',
      formTitleMethodB: 'Verifique sus datos, adjunte documentos de respaldo si lo necesita y firme abajo.',
      formSubMethodA: 'Revise los datos enviados en su nombre y confirme su autorización abajo.',
      formSubMethodB: 'Verifique sus datos, adjunte documentos de respaldo si lo necesita y firme abajo.',
      stepLabel1: 'Identidad e Info',
      stepLabel2: 'Residencia y Declaraciones',
      stepLabel2Supporter: 'Vivienda Actual',
      stepLabel3: 'Empleo e Ingresos',
      stepLabel4: 'Documentos, Revisión y Envío',
      stepTitles: [
        'Identidad e Información Personal',
        'Residencia y Declaraciones',
        'Empleo, Ingresos y Referencias',
        'Documentos, Revisión y Consentimiento',
      ],
      stepTitlesSupporter: [
        'Identidad e Información Personal',
        'Dirección Residencial y Vivienda',
        'Empleo, Ingresos y Referencias',
        'Documentos, Revisión y Consentimiento',
      ],
      howItWorks: 'Resumen del Proceso',
      ovStep1Title: '1. Sus Datos',
      ovStep1Desc: 'Complete sus datos personales, de residencia e ingresos en privado.',
      ovStep2Title: '2. Hogar Sincronizado',
      ovStep2Desc: 'Su información se vincula directamente al expediente principal sin duplicados.',
      ovStep3Title: '3. Revisión (24–48 hrs)',
      ovStep3Desc: 'La evaluación inicia cuando todos los miembros autorizan y la tarifa está coordinada.',
      step1Heading: 'Datos Personales y de Identidad',
      step2Heading: 'Historial de Residencia y Declaraciones',
      step2HeadingSupporter: 'Detalles de Residencia Actual',
      step3Heading: 'Empleo, Ingresos y Referencias',
      step4Heading: 'Documentos, Revisión y Autorización',
      step4Sub: 'Verifique sus datos, adjunte documentos de respaldo si lo necesita y firme abajo.',
      requiredField: 'Campo obligatorio',
      privacyNoteShort: 'Cifrado y nunca compartido con otros miembros del hogar',
      roleLabels: {
        co_applicant: 'Co-Solicitante (Adulto Ocupante)',
        guarantor: 'Garante (Respaldo Financiero)',
        co_signer: 'Co-Firmante',
      },
      roleBanners: {
        co_applicant: 'Participa como co-solicitante adulto que residirá en la vivienda. Complete cada paso en privado para adjuntar sus datos a esta solicitud.',
        guarantor: 'Participa como Garante no ocupante brindando respaldo financiero. Solo solicitamos su dirección residencial, situación de vivienda, ingresos y autorización—sin preguntas de ocupación.',
        co_signer: 'Participa como Co-Firmante en esta solicitud. Complete su dirección residencial, situación de vivienda, ingresos y autorización abajo.',
      },
      methodATitle: 'Datos Enviados en Su Nombre',
      methodASub: 'El solicitante principal proporcionó estos datos iniciales. Revíselos antes de autorizar la verificación.',
      reviewHeading: 'Revise Sus Datos Ingresados',
      summaryGroup1: 'Identidad e Información Personal',
      summaryGroup2: 'Residencia y Declaraciones',
      summaryGroup3: 'Empleo e Ingresos',
      summarySubmitted: 'Detalles del Perfil del Solicitante',
      summaryEdit: 'Editar',
      fFirstName: 'Nombre',
      fLastName: 'Apellido',
      fPhone: 'Teléfono',
      fDob: 'Fecha de Nacimiento (18+)',
      fDobHint: 'Debe tener al menos 18 años de edad.',
      fSsnMode: 'Método de Verificación de Identidad',
      ssnModeLast4: 'Últimos 4 Dígitos del SSN (Recomendado)',
      ssnModeLast4Desc: 'Ingrese solo los últimos 4 dígitos de su Número de Seguro Social (XXXX) para verificación.',
      ssnModeAlt: 'Verificación Alternativa (Sin SSN)',
      ssnModeAltDesc: 'Use ITIN, Pasaporte, Licencia de Conducir o Visa en lugar del SSN.',
      fSsn: 'Número de Seguro Social (Últimos 4 Dígitos)',
      fSsnLast4: 'Número de Seguro Social (Últimos 4 Dígitos)',
      fSsnHint: 'Últimos 4 dígitos únicamente (XXXX) — nunca almacenado en borradores',
      fSsnHintLast4: 'Últimos 4 dígitos únicamente (XXXX) — nunca almacenado en borradores',
      fIdType: 'Tipo de Identificación Oficial (Opcional)',
      fIdTypeReq: 'Tipo de Identificación Oficial',
      fIdNum: 'Número de Identificación (Opcional)',
      fIdNumReq: 'Número de Identificación Oficial',
      fAddress: 'Dirección Actual',
      fHousingStatus: 'Situación Actual de Vivienda',
      optSelectHousing: 'Seleccionar situación…',
      optHousingRent: 'Renta',
      optHousingOwn: 'Propietario (Sin Hipoteca)',
      optHousingMortgage: 'Propietario (Con Hipoteca)',
      optHousingFamily: 'Vive con Familia / Amigos',
      optHousingFirstTime: 'Primer Inquilino',
      optHousingOther: 'Otro',
      fPrevHousingStatus: 'Situación de Vivienda Anterior',
      fResDuration: 'Tiempo en la Dirección Actual',
      fCurrentRent: 'Renta o Hipoteca Mensual Actual',
      fLandlordName: 'Arrendador o Propiedad Actual',
      fLandlordPhone: 'Teléfono del Arrendador',
      fReasonLeaving: 'Motivo de Mudanza',
      togglePriorRes: 'He vivido en mi dirección actual menos de 24 meses (agregar dirección anterior)',
      fPriorTitle: 'Residencia Anterior (Menos de 24 Meses en la Dirección Actual)',
      fPrevAddress: 'Dirección Anterior',
      fPrevDuration: 'Tiempo en la Dirección Anterior',
      fPrevLandlordName: 'Arrendador Anterior',
      fPrevLandlordPhone: 'Teléfono del Arrendador Anterior',
      disclosuresHeading: 'Declaraciones de Antecedentes',
      disclosuresSub: 'Responda con precisión — cada situación se evalúa individualmente.',
      fEmpStatus: 'Situación Laboral',
      fEmployer: 'Empleador',
      fEmployerAddress: 'Dirección del Empleador / Negocio (Opcional)',
      fJobTitle: 'Puesto u Ocupación',
      fEmpStartDate: 'Fecha de Inicio (Opcional)',
      fEmpDuration: 'Antigüedad Laboral',
      fSupervisorName: 'Nombre del Supervisor (Opcional)',
      fSupervisorPhone: 'Teléfono del Supervisor (Opcional)',
      fMonthlyIncome: 'Ingreso Bruto Mensual ($)',
      fOtherIncome: 'Ingresos Mensuales Adicionales (Opcional)',
      fSupportNotes: 'Notas de Respaldo Financiero (Opcional)',
      contactsTitle: 'Referencia Personal y Contacto de Emergencia (Opcional)',
      contactsSub: 'Útil si no podemos localizarle directamente durante la verificación o firma.',
      fRefName: 'Nombre de Referencia Personal',
      fRefPhone: 'Teléfono de Referencia',
      fRefRel: 'Relación',
      fEmergName: 'Contacto de Emergencia',
      fEmergPhone: 'Teléfono de Emergencia',
      fEmergRel: 'Relación',
      fEvicted: '¿Desalojos previos?',
      fBankruptcy: '¿Bancarrota en los últimos 7 años?',
      fCriminal: '¿Delitos graves o antecedentes penales relevantes?',
      fBankruptcyExplain: 'Explicación de Bancarrota y Estado Actual',
      fCriminalExplain: 'Explicación de Antecedentes y Fecha',
      optYes: 'Sí',
      optNo: 'No',
      docsTitle: 'Documentos de Respaldo',
      docsSub: 'Adjunte fotos o PDFs abajo para agilizar la revisión, o envíe ahora y suba en cualquier momento desde el Portal del Residente. Aceptados: PDF, JPG, PNG, WebP · Hasta 10 MB por archivo.',
      docsSubMethodB: 'Adjunte fotos o PDFs abajo para agilizar la revisión, o envíe ahora y suba en cualquier momento desde el Portal del Residente. Aceptados: PDF, JPG, PNG, WebP · Hasta 10 MB por archivo.',
      docsSubMethodA: 'Opcional: Adjunte documentos de respaldo (identificación oficial, recibos de pago o respaldo financiero) ahora o luego en el Portal del Residente.',
      optBadge: 'Opcional',
      attachedCount: 'adjunto(s)',
      browseFile: 'Elegir Archivo',
      addMoreFile: 'Agregar Otro',
      takePhoto: 'Tomar Foto',
      uploading: 'Comprimiendo y subiendo…',
      uploadOk: 'Documento subido y adjuntado a su perfil.',
      fcraTitle: 'Autorización y Divulgación (Cumplimiento FCRA)',
      fcraOccupantP1: 'Al marcar las casillas y confirmar, autoriza a Choice Properties y a sus agencias de informes a verificar su historial crediticio, historial de alquiler y desalojos, empleo, ingresos y antecedentes públicos para esta solicitud.',
      fcraSupporterP1: 'Al marcar las casillas y confirmar, autoriza a Choice Properties y a sus agencias de informes a verificar su historial crediticio, empleo, ingresos y antecedentes públicos para evaluar su respaldo financiero en esta solicitud.',
      fcraP2: 'Certifica que toda la información proporcionada es verídica, precisa y completa. Proporcionar información falsa es motivo de rechazo o terminación.',
      chk1Title: '1. Identidad y Exactitud de la Solicitud',
      chk2Title: '2. Consentimiento de Verificación de Crédito y Antecedentes',
      chk2Occupant: 'Autorizo a Choice Properties a realizar verificaciones de crédito, antecedentes, desalojos y referencias de arrendador/empleador y enviar actualizaciones electrónicas.',
      chk2Supporter: 'Autorizo a Choice Properties a realizar verificaciones de crédito, antecedentes e ingresos para mi rol en esta solicitud y enviar actualizaciones electrónicas.',
      btnSubmit: 'Confirmar Consentimiento',
      btnSubmitMethodA: 'Confirmar Consentimiento',
      btnSubmitMethodB: 'Enviar Mis Datos y Confirmar Consentimiento',
      submitting: 'Enviando y Registrando Consentimiento…',
      btnPrev: 'Atrás',
      btnNext: 'Continuar',
      reappTitle: 'Protección de Reaplicación',
      reappText: 'Si la solicitud del hogar no es aprobada tras el pago (o se retira antes de la revisión), recibe 2 créditos reutilizables válidos por 30 días.',
      creditPolicy: 'Política de Crédito',
      holdPolicy: 'Depósito de Reserva',
      appPolicy: 'Política de Solicitud',
      errMissingToken: 'Enlace Faltante',
      errMissingTokenDesc: 'Esta página requiere un enlace privado válido de su correo o SMS.',
      errMissingFirstName: 'Ingrese su nombre.',
      errMissingLastName: 'Ingrese su apellido.',
      errInvalidDob: 'Ingrese una Fecha de Nacimiento válida (debe tener al menos 18 años).',
      errMissingLast4: 'Ingrese los últimos 4 dígitos válidos de su SSN.',
      errMissingAltId: 'Seleccione el tipo e ingrese el número de su identificación oficial alternativa.',
      errMissingAddress: 'Ingrese su dirección residencial actual.',
      errMissingHousing: 'Seleccione su situación actual de vivienda.',
      errMissingEmp: 'Seleccione su situación laboral o de ingresos.',
      errMissingIncome: 'Ingrese su ingreso bruto mensual (ingrese 0 si no tiene).',
      errMissingBankruptcyExplain: 'Por favor brinde una breve explicación de la bancarrota.',
      errMissingCriminalExplain: 'Por favor brinde una breve explicación de los antecedentes.',
      ssnOnFilePrefix: 'SSN cifrado registrado (•••-••-',
      show: 'Ver',
      hide: 'Ocultar',
      summaryName: 'Nombre Completo',
      summaryPhone: 'Teléfono',
      summaryDob: 'Fecha de Nacimiento',
      summarySsn: 'Verificación de Identidad',
      summaryAddress: 'Dirección Residencial',
      summaryHousing: 'Situación de Vivienda',
      summaryEmp: 'Situación Laboral',
      summaryMonthly: 'Ingreso Bruto Mensual',
      summaryOther: 'Ingresos Adicionales',
      summaryLandlord: 'Arrendador Actual',
      summaryReason: 'Motivo de Mudanza',
      summaryDocs: 'Documentos Adjuntos',
      providedOnFile: 'Cifrado en archivo',
    },
  };

  let currentLang = 'en';
  let pageData = null;
  let uploadedDocs = [];
  let isMethodB = false;
  let isSyncMode = false;
  let syncTokenValue = '';
  let applicantRole = 'co_applicant';
  let baseUrl = '';
  let anonKey = '';
  let consentToken = '';
  let currentStep = 1;

  // IMPORTANT: DRAFT_FIELD_IDS intentionally NEVER includes 'mb-ssn' so sensitive digits never hit sessionStorage.
  const DRAFT_FIELD_IDS = [
    'mb-first-name', 'mb-last-name', 'mb-phone', 'mb-dob', 'mb-id-type', 'mb-id-number',
    'mb-address', 'mb-housing-status', 'mb-residency-duration', 'mb-current-rent',
    'mb-landlord-name', 'mb-landlord-phone', 'mb-reason-leaving',
    'mb-prev-housing-status', 'mb-prev-address', 'mb-prev-res-duration',
    'mb-prev-landlord-name', 'mb-prev-landlord-phone',
    'mb-emp-status', 'mb-employer', 'mb-employer-address', 'mb-job-title',
    'mb-emp-start-date', 'mb-emp-duration', 'mb-supervisor-name', 'mb-supervisor-phone',
    'mb-monthly-income', 'mb-other-income', 'mb-support-notes',
    'mb-ref1-name', 'mb-ref1-phone', 'mb-ref1-rel',
    'mb-emerg-name', 'mb-emerg-phone', 'mb-emerg-rel',
    'mb-bankruptcy-explain', 'mb-criminal-explain',
    'mb-pay-primary', 'mb-pay-alt', 'mb-pay-third',
  ];

  const PHONE_FIELD_IDS = [
    'mb-phone',
    'mb-landlord-phone',
    'mb-prev-landlord-phone',
    'mb-supervisor-phone',
    'mb-ref1-phone',
    'mb-emerg-phone',
  ];

  function normalizeRole(raw) {
    const s = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (s === 'guarantor') return 'guarantor';
    if (s === 'co_signer' || s === 'cosigner') return 'co_signer';
    return 'co_applicant';
  }

  function t(key) {
    return (STR[currentLang] && STR[currentLang][key]) || STR.en[key] || '';
  }

  function getToken() {
    const searchToken = new URLSearchParams(location.search).get('token');
    if (searchToken && searchToken.trim()) return searchToken.trim();
    const rawHash = (location.hash || '').replace(/^#/, '');
    if (rawHash) {
      const hashToken = new URLSearchParams(rawHash).get('token');
      if (hashToken && hashToken.trim()) return hashToken.trim();
    }
    return '';
  }

  function getSyncToken() {
    const st = new URLSearchParams(location.search).get('sync_token');
    if (st && st.trim()) return st.trim();
    const rawHash = (location.hash || '').replace(/^#/, '');
    if (rawHash) {
      const hst = new URLSearchParams(rawHash).get('sync_token');
      if (hst && hst.trim()) return hst.trim();
    }
    return '';
  }

  function isHandoffMode() {
    return new URLSearchParams(location.search).get('handoff') === '1';
  }

  function draftStorageKey(tok) {
    return 'cp_co_draft_' + String(tok || '').slice(0, 12);
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatPhoneInput(value) {
    let digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
    digits = digits.slice(0, 10);
    if (digits.length >= 7) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    if (digits.length >= 4) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
    return digits;
  }

  function shouldAutoShowPriorRes(durationStr) {
    const raw = String(durationStr || '').trim().toLowerCase();
    if (!raw) return false;
    const yrMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:yr|year|año)/);
    if (yrMatch) return Number(yrMatch[1]) < 2;
    const moMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:mo|month|mes)/);
    if (moMatch) return Number(moMatch[1]) < 24;
    if (/^less\s+than|^under|^<\s*2/i.test(raw)) return true;
    return false;
  }

  function syncPriorResidenceVisibility() {
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const wrap = document.getElementById('mb-prior-residence-wrap');
    const toggle = document.getElementById('mb-less-than-24mo');
    if (!wrap) return;
    if (isSupporter) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = toggle && toggle.checked ? '' : 'none';
  }

  function collectPaymentPrefs() {
    const wrap = document.getElementById('member-pay-prefs-fields');
    if (!wrap || wrap.style.display === 'none') return null;
    const p1 = (document.getElementById('mb-pay-primary')?.value || '').trim();
    const p2 = (document.getElementById('mb-pay-alt')?.value || '').trim();
    const p3 = (document.getElementById('mb-pay-third')?.value || '').trim();
    if (!p1 && !p2 && !p3) return null;
    return {
      primary_payment_method: p1 || null,
      alternative_payment_method: p2 || null,
      third_choice_payment_method: p3 || null,
    };
  }

  function renderMemberPaymentUi(data) {
    const block = document.getElementById('member-payment-block');
    const titleEl = document.getElementById('member-pay-title');
    const subEl = document.getElementById('member-pay-sub');
    const fieldsEl = document.getElementById('member-pay-prefs-fields');
    if (!block || !titleEl || !subEl || !fieldsEl) return;

    const mode = String(data.household_payment_mode || 'centralized').toLowerCase();
    const isPayer = mode === 'split'
      || (mode === 'member_covered' && (
        (data.fee_payer_uid && data.member_uid && data.fee_payer_uid === data.member_uid)
        || (data.fee_payer_email && data.applicant_email && String(data.fee_payer_email).toLowerCase() === String(data.applicant_email).toLowerCase())
      ));
    const payerName = data.fee_payer_name || data.primary_name || (currentLang === 'es' ? 'el solicitante principal' : 'the primary applicant');

    if (mode === 'split') {
      titleEl.textContent = currentLang === 'es' ? 'Su Tarifa Individual de Solicitud ($50)' : 'Your Individual Application Fee ($50)';
      subEl.textContent = currentLang === 'es'
        ? 'Su hogar eligió dividir las tarifas. Elija sus métodos de pago preferidos; nuestro equipo coordinará su tarifa después de enviar.'
        : 'Your household selected split fees. Choose your preferred payment method(s) below — our team will coordinate your $50 fee after submission.';
    } else if (mode === 'member_covered') {
      titleEl.textContent = currentLang === 'es' ? 'Coordinación de Tarifa del Hogar' : 'Household Fee Coordination';
      subEl.textContent = isPayer
        ? (currentLang === 'es'
            ? 'Fue designado para cubrir la tarifa total del hogar ($50 por adulto). Seleccione sus métodos de pago preferidos.'
            : 'You are designated to cover the full household screening fee ($50 per adult). Please choose your preferred payment method(s) below.')
        : (currentLang === 'es'
            ? `La tarifa de solicitud ($50) será coordinada por ${payerName}. No necesita seleccionar un método de pago aquí.`
            : `Your $50 screening fee is being covered by ${payerName}. No payment method is needed from you here.`);
    } else {
      titleEl.textContent = currentLang === 'es' ? 'Tarifa Coordinada con el Solicitante Principal' : 'Fee Coordinated With Primary Applicant';
      subEl.textContent = currentLang === 'es'
        ? `Su tarifa de solicitud ($50) se coordina junto con ${payerName}. No necesita seleccionar un método de pago aquí.`
        : `Your $50 screening fee is being coordinated together with ${payerName}. No payment method is needed from you here.`;
    }

    fieldsEl.style.display = isPayer ? '' : 'none';
    block.style.display = '';

    const prefs = data.payment_preferences || {};
    if (prefs.primary_payment_method) {
      const el = document.getElementById('mb-pay-primary');
      if (el) el.value = prefs.primary_payment_method;
    }
    if (prefs.alternative_payment_method) {
      const el = document.getElementById('mb-pay-alt');
      if (el) el.value = prefs.alternative_payment_method;
    }
    if (prefs.third_choice_payment_method) {
      const el = document.getElementById('mb-pay-third');
      if (el) el.value = prefs.third_choice_payment_method;
    }
  }

  function updateConsentProgress() {
    const wrap = document.getElementById('consent-progress-wrap');
    const fill = document.getElementById('consent-progress-fill');
    const pctEl = document.getElementById('consent-progress-pct');
    const textEl = document.getElementById('consent-progress-text');
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const titles = isSupporter ? STR[currentLang].stepTitlesSupporter : STR[currentLang].stepTitles;
    const activeStep = isMethodB ? Math.max(1, Math.min(4, currentStep)) : 4;
    const stepLabel = titles[activeStep - 1] || '';
    const stepStr = currentLang === 'es'
      ? `Paso ${activeStep} de 4: ${stepLabel}`
      : `Step ${activeStep} of 4: ${stepLabel}`;

    if (wrap) wrap.setAttribute('data-progress-text', stepStr);
    if (textEl) textEl.textContent = stepStr;

    const progressPct = isMethodB ? ((activeStep - 1) / 3) * 100 : 100;
    if (fill) fill.style.width = `${progressPct}%`;
    if (pctEl) pctEl.textContent = `${Math.round(progressPct)}%`;
  }

  function saveDraft(tok) {
    if (!tok || !isMethodB) return;
    try {
      const snap = {};
      DRAFT_FIELD_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.value) snap[id] = el.value;
      });
      const priorChk = document.getElementById('mb-less-than-24mo');
      if (priorChk && priorChk.checked) snap.__priorResChecked = '1';
      sessionStorage.setItem(draftStorageKey(tok), JSON.stringify(snap));
    } catch (_) {}
  }

  function restoreDraft(tok) {
    if (!tok || !isMethodB) return;
    try {
      const raw = sessionStorage.getItem(draftStorageKey(tok));
      if (!raw) return;
      const snap = JSON.parse(raw);
      DRAFT_FIELD_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el && !el.value && snap[id]) el.value = snap[id];
      });
      const priorChk = document.getElementById('mb-less-than-24mo');
      if (priorChk && (snap.__priorResChecked === '1' || snap['mb-prev-address'] || snap['mb-prev-landlord-name'])) {
        priorChk.checked = true;
      }
      syncPriorResidenceVisibility();
    } catch (_) {}
  }

  function clearDraftAndInputs(tok) {
    try { if (tok) sessionStorage.removeItem(draftStorageKey(tok)); } catch (_) {}
    const ssnEl = document.getElementById('mb-ssn');
    if (ssnEl) ssnEl.value = '';
    DRAFT_FIELD_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
  }

  function showState(state) {
    ['loading', 'error', 'success', 'form'].forEach((s) => {
      const el = document.getElementById('state-' + s);
      if (el) el.style.display = s === state ? '' : 'none';
    });
    const banner = document.getElementById('propertyContextBanner');
    if (banner) {
      banner.style.display = (state === 'form' || state === 'success') && pageData ? '' : 'none';
    }
    const progressWrap = document.getElementById('consent-progress-wrap');
    if (progressWrap) {
      progressWrap.style.display = state === 'form' && isMethodB ? '' : 'none';
    }
  }

  function fmtDate(d) {
    if (!d) return '—';
    try {
      return new Date(d).toLocaleString(currentLang === 'es' ? 'es-US' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return String(d);
    }
  }

  function showError(title, msg, options) {
    const titleEl = document.getElementById('err-title');
    const msgEl = document.getElementById('err-message');
    const portalBtn = document.getElementById('err-portal-btn');
    if (titleEl && title) titleEl.textContent = title;
    if (msgEl && msg) msgEl.textContent = msg;
    if (portalBtn && options && options.portalHref) {
      portalBtn.href = options.portalHref;
    }
    showState('error');
  }

  function ageInYears(dobStr) {
    if (!dobStr) return null;
    const dob = new Date(dobStr);
    if (Number.isNaN(dob.getTime())) return null;
    const now = new Date();
    let age = now.getFullYear() - dob.getFullYear();
    const m = now.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) age--;
    return age;
  }

  const DOC_SLOTS = [
    { key: 'gov_id_front', docType: 'government_id', side: 'front', icon: 'fa-id-card', title: 'Government ID (Front)', titleEs: 'ID Oficial (Frente)', sub: 'Photo side of driver\'s license or passport', subEs: 'Frente con foto de licencia o pasaporte', capture: 'environment' },
    { key: 'gov_id_back', docType: 'government_id', side: 'back', icon: 'fa-address-card', title: 'Government ID (Back)', titleEs: 'ID Oficial (Reverso)', sub: 'Back side / barcode of your ID', subEs: 'Reverso / código de barras', capture: 'environment' },
    { key: 'pay_stub', docType: 'pay_stub', side: null, icon: 'fa-money-check-dollar', title: 'Recent Pay Stub(s)', titleEs: 'Recibos de Pago', sub: 'Last 30–60 days of earnings', subEs: 'Últimos 30–60 días de ingresos', capture: '' },
    { key: 'bank_statement', docType: 'bank_statement', side: null, icon: 'fa-landmark', title: 'Bank Statement', titleEs: 'Estado de Cuenta', sub: 'Most recent full monthly statement', subEs: 'Estado de cuenta mensual reciente', capture: '' },
    { key: 'guarantor_support', docType: 'guarantor_support', side: null, icon: 'fa-file-invoice-dollar', title: 'Proof of Income / Support', titleEs: 'Comprobante de Apoyo / Ingresos', sub: 'Tax return, benefit letter, or reserves', subEs: 'Declaración fiscal, beneficios o reservas', capture: '' },
    { key: 'other', docType: 'applicant_upload', side: null, icon: 'fa-paperclip', title: 'Other Supporting Document', titleEs: 'Otro Documento', sub: 'PDF, JPG, PNG, or WEBP', subEs: 'PDF, JPG, PNG o WEBP', capture: '' },
  ];

  function getSelectedSsnMode() {
    const checked = document.querySelector('input[name="mb-ssn-mode"]:checked');
    return checked && checked.value === 'alternative_id' ? 'alternative_id' : 'last4';
  }

  function syncSsnModeUi() {
    const mode = getSelectedSsnMode();
    document.querySelectorAll('#mb-ssn-mode-row .method-option-card').forEach((lbl) => {
      const inp = lbl.querySelector('input[type="radio"]');
      lbl.classList.toggle('active', Boolean(inp && inp.checked));
    });
    const ssnGroup = document.getElementById('mb-ssn-group');
    const ssnInput = document.getElementById('mb-ssn');
    const ssnLabelEl = document.getElementById('mb-ssn-label');
    const ssnHintText = document.getElementById('mb-ssn-hint-text');
    const idTypeLabel = document.getElementById('mb-id-type-label');
    const idNumLabel = document.getElementById('mb-id-num-label');

    if (pageData && pageData.has_ssn) {
      if (ssnGroup) ssnGroup.style.display = '';
      if (ssnLabelEl) {
        ssnLabelEl.textContent = t('fSsnLast4');
        ssnLabelEl.classList.remove('required');
      }
      if (idTypeLabel) {
        idTypeLabel.textContent = t('fIdType');
        idTypeLabel.classList.remove('required');
      }
      if (idNumLabel) {
        idNumLabel.textContent = t('fIdNum');
        idNumLabel.classList.remove('required');
      }
      return;
    }

    if (mode === 'alternative_id') {
      if (ssnGroup) ssnGroup.style.display = 'none';
      if (ssnInput) ssnInput.value = '';
      if (idTypeLabel) {
        idTypeLabel.textContent = t('fIdTypeReq');
        idTypeLabel.classList.add('required');
      }
      if (idNumLabel) {
        idNumLabel.textContent = t('fIdNumReq');
        idNumLabel.classList.add('required');
      }
    } else {
      if (ssnGroup) ssnGroup.style.display = '';
      if (idTypeLabel) {
        idTypeLabel.textContent = t('fIdType');
        idTypeLabel.classList.remove('required');
      }
      if (idNumLabel) {
        idNumLabel.textContent = t('fIdNum');
        idNumLabel.classList.remove('required');
      }
      if (ssnInput) {
        ssnInput.maxLength = 4;
        ssnInput.placeholder = '1234';
        const d = String(ssnInput.value || '').replace(/\D/g, '');
        if (d.length > 4) ssnInput.value = d.slice(-4);
      }
      if (ssnLabelEl) {
        ssnLabelEl.textContent = t('fSsnLast4');
        ssnLabelEl.classList.add('required');
      }
      if (ssnHintText) ssnHintText.textContent = t('fSsnHintLast4');
    }
  }

  function syncDisclosureExplanations() {
    const bankYes = document.querySelector('input[name="mb-has-bankruptcy"][value="yes"]')?.checked;
    const crimYes = document.querySelector('input[name="mb-has-criminal"][value="yes"]')?.checked;
    const bankWrap = document.getElementById('mb-bankruptcy-explain-group');
    const crimWrap = document.getElementById('mb-criminal-explain-group');
    if (bankWrap) bankWrap.style.display = bankYes ? '' : 'none';
    if (crimWrap) crimWrap.style.display = crimYes ? '' : 'none';
  }

  function syncMbHousingStatusUi() {
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const statusEl = document.getElementById('mb-housing-status');
    const status = String(statusEl?.value || '').trim();
    const isEs = currentLang === 'es';

    if (isSupporter) {
      const notesEl = document.getElementById('mb-support-notes');
      if (notesEl) {
        if (status === 'Own') {
          notesEl.placeholder = isEs
            ? 'Opcional: patrimonio de vivienda propia, ahorros líquidos o alcance del respaldo…'
            : 'Optional details on home equity, liquid reserves, or how you are supporting this household…';
        } else if (status === 'Mortgage') {
          notesEl.placeholder = isEs
            ? 'Opcional: pago hipotecario actual, ahorros líquidos o alcance del respaldo…'
            : 'Optional details on current mortgage obligation, reserves, or how you are supporting this household…';
        } else if (status === 'Rent') {
          notesEl.placeholder = isEs
            ? 'Opcional: renta mensual actual, ahorros o alcance del respaldo…'
            : 'Optional details on current monthly rent, reserves, or how you are supporting this household…';
        } else {
          notesEl.placeholder = isEs
            ? 'Opcional: detalles sobre ahorros, bienes o respaldo financiero para este hogar…'
            : 'Optional details on savings, assets, or how you are supporting this household…';
        }
      }
      return;
    }

    const rentGrp = document.getElementById('mb-rent-group');
    const rentLbl = document.getElementById('mb-rent-label');
    const rentInput = document.getElementById('mb-current-rent');
    const rentHint = document.getElementById('mb-rent-hint');
    const llNameGrp = document.getElementById('mb-landlord-name-group');
    const llNameLbl = document.getElementById('mb-landlord-name-label');
    const llPhoneGrp = document.getElementById('mb-landlord-phone-group');
    const llPhoneLbl = document.getElementById('mb-landlord-phone-label');
    const reasonLbl = document.getElementById('mb-reason-leaving-label');
    const reasonHint = document.getElementById('mb-reason-hint');
    const llNameInput = document.getElementById('mb-landlord-name');
    const llPhoneInput = document.getElementById('mb-landlord-phone');

    if (status === 'Own') {
      if (rentGrp) rentGrp.style.display = 'none';
      if (rentInput) rentInput.value = '';
      if (llNameGrp) llNameGrp.style.display = 'none';
      if (llNameInput) llNameInput.value = '';
      if (llPhoneGrp) llPhoneGrp.style.display = 'none';
      if (llPhoneInput) llPhoneInput.value = '';
      if (reasonLbl) reasonLbl.textContent = isEs ? 'Motivo de mudanza / reubicación (Opcional)' : 'Reason for Moving / Relocating (Optional)';
      if (reasonHint) {
        reasonHint.textContent = isEs
          ? 'No se requiere arrendador ni pago mensual para viviendas propias sin hipoteca.'
          : 'No landlord or monthly housing payment required for homes owned free and clear.';
        reasonHint.style.display = 'block';
      }
    } else if (status === 'First-Time Renter') {
      if (rentGrp) rentGrp.style.display = '';
      if (rentLbl) rentLbl.textContent = isEs ? 'Aporte Mensual de Vivienda ($0 si no paga)' : 'Monthly Housing Contribution ($0 if none)';
      if (rentHint) {
        rentHint.textContent = isEs ? 'No se requiere arrendador previo para quienes alquilan por primera vez.' : 'No prior landlord required for first-time renters.';
        rentHint.style.display = 'block';
      }
      if (llNameGrp) llNameGrp.style.display = 'none';
      if (llNameInput) llNameInput.value = '';
      if (llPhoneGrp) llPhoneGrp.style.display = 'none';
      if (llPhoneInput) llPhoneInput.value = '';
      if (reasonLbl) reasonLbl.textContent = isEs ? 'Motivo de mudanza' : 'Reason for Moving';
      if (reasonHint) { reasonHint.textContent = ''; reasonHint.style.display = 'none'; }
    } else if (status === 'Mortgage') {
      if (rentGrp) rentGrp.style.display = '';
      if (rentLbl) rentLbl.textContent = isEs ? 'Pago Mensual Actual de Hipoteca' : 'Current Monthly Mortgage Payment';
      if (rentHint) {
        rentHint.textContent = isEs ? 'Pago mensual aproximado de hipoteca.' : 'Approximate monthly mortgage payment.';
        rentHint.style.display = 'block';
      }
      if (llNameGrp) llNameGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = isEs ? 'Banco / Administrador de Hipoteca (Opcional)' : 'Mortgage Lender / Servicer (Optional)';
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llPhoneLbl) llPhoneLbl.textContent = isEs ? 'Teléfono del Banco / Entidad (Opcional)' : 'Lender / Servicer Phone (Optional)';
      if (reasonLbl) reasonLbl.textContent = isEs ? 'Motivo de mudanza (Opcional)' : 'Reason for Moving (Optional)';
      if (reasonHint) { reasonHint.textContent = ''; reasonHint.style.display = 'none'; }
    } else if (status === 'Living with Family' || status === 'Family') {
      if (rentGrp) rentGrp.style.display = '';
      if (rentLbl) rentLbl.textContent = isEs ? 'Aporte Mensual de Vivienda ($0 si no paga)' : 'Monthly Housing Contribution ($0 if none)';
      if (rentHint) {
        rentHint.textContent = isEs ? 'Deje en blanco o ingrese $0 si no paga renta.' : 'Leave blank or enter $0 if you do not pay monthly housing costs.';
        rentHint.style.display = 'block';
      }
      if (llNameGrp) llNameGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = isEs ? 'Nombre del Anfitrión / Familiar (Opcional)' : 'Host / Family Member Name (Optional)';
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llPhoneLbl) llPhoneLbl.textContent = isEs ? 'Teléfono del Anfitrión (Opcional)' : 'Host / Family Phone (Optional)';
      if (reasonLbl) reasonLbl.textContent = isEs ? 'Motivo de mudanza' : 'Reason for Moving';
      if (reasonHint) { reasonHint.textContent = ''; reasonHint.style.display = 'none'; }
    } else if (status === 'Other') {
      if (rentGrp) rentGrp.style.display = '';
      if (rentLbl) rentLbl.textContent = isEs ? 'Costo Mensual de Vivienda (Opcional)' : 'Monthly Housing Cost (Optional)';
      if (rentHint) { rentHint.textContent = ''; rentHint.style.display = 'none'; }
      if (llNameGrp) llNameGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = isEs ? 'Contacto de Propiedad (Opcional)' : 'Property Contact Name (Optional)';
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llPhoneLbl) llPhoneLbl.textContent = isEs ? 'Teléfono de Contacto (Opcional)' : 'Contact Phone (Optional)';
      if (reasonLbl) reasonLbl.textContent = isEs ? 'Describa su Vivienda Actual y Motivo' : 'Describe Current Housing & Reason for Moving';
      if (reasonHint) { reasonHint.textContent = ''; reasonHint.style.display = 'none'; }
    } else {
      if (rentGrp) rentGrp.style.display = '';
      if (rentLbl) rentLbl.textContent = t('fCurrentRent');
      if (rentHint) { rentHint.textContent = ''; rentHint.style.display = 'none'; }
      if (llNameGrp) llNameGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = t('fLandlordName');
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llPhoneLbl) llPhoneLbl.textContent = t('fLandlordPhone');
      if (reasonLbl) reasonLbl.textContent = t('fReasonLeaving');
      if (reasonHint) { reasonHint.textContent = ''; reasonHint.style.display = 'none'; }
    }
  }

  function syncMbPriorHousingUi() {
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    if (isSupporter) return;
    const prevStatus = String(document.getElementById('mb-prev-housing-status')?.value || '').trim();
    const isEs = currentLang === 'es';
    const llNameGrp = document.getElementById('mb-prev-landlord-name-group');
    const llPhoneGrp = document.getElementById('mb-prev-landlord-phone-group');
    const llNameLbl = document.getElementById('mb-prev-landlord-name-label');
    const llPhoneLbl = document.getElementById('mb-prev-landlord-phone-label');
    const llNameInput = document.getElementById('mb-prev-landlord-name');
    const llPhoneInput = document.getElementById('mb-prev-landlord-phone');

    if (prevStatus === 'Own' || prevStatus === 'Mortgage' || prevStatus === 'First-Time Renter') {
      if (llNameGrp) llNameGrp.style.display = 'none';
      if (llPhoneGrp) llPhoneGrp.style.display = 'none';
      if (llNameInput) llNameInput.value = '';
      if (llPhoneInput) llPhoneInput.value = '';
    } else if (prevStatus === 'Living with Family' || prevStatus === 'Family' || prevStatus === 'Other') {
      if (llNameGrp) llNameGrp.style.display = '';
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = prevStatus === 'Other'
        ? (isEs ? 'Contacto de Propiedad Anterior (Opcional)' : 'Previous Property Contact (Optional)')
        : (isEs ? 'Anfitrión / Familiar Anterior (Opcional)' : 'Previous Host / Family Name (Optional)');
      if (llPhoneLbl) llPhoneLbl.textContent = prevStatus === 'Other'
        ? (isEs ? 'Teléfono de Contacto Anterior (Opcional)' : 'Previous Contact Phone (Optional)')
        : (isEs ? 'Teléfono del Anfitrión Anterior (Opcional)' : 'Previous Host Phone (Optional)');
    } else {
      if (llNameGrp) llNameGrp.style.display = '';
      if (llPhoneGrp) llPhoneGrp.style.display = '';
      if (llNameLbl) llNameLbl.textContent = t('fPrevLandlordName');
      if (llPhoneLbl) llPhoneLbl.textContent = t('fPrevLandlordPhone');
    }
  }

  function syncMbEmploymentStatusUi() {
    const status = String(document.getElementById('mb-emp-status')?.value || '').trim();
    const isEs = currentLang === 'es';
    const show = (id, visible) => {
      const el = document.getElementById(id);
      if (el) el.style.display = visible ? '' : 'none';
    };
    const clear = (id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    };
    const setLbl = (id, enTxt, esTxt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = isEs ? esTxt : enTxt;
    };
    const incInput = document.getElementById('mb-monthly-income');
    const incHint = document.getElementById('mb-income-hint');
    const otherHint = document.getElementById('mb-other-income-hint');

    if (status === 'Unemployed') {
      show('mb-employer-group', false); clear('mb-employer');
      show('mb-employer-address-group', false); clear('mb-employer-address');
      show('mb-job-title-group', false); clear('mb-job-title');
      show('mb-emp-start-date-group', false); clear('mb-emp-start-date');
      show('mb-emp-duration-group', false); clear('mb-emp-duration');
      show('mb-supervisor-name-group', false); clear('mb-supervisor-name');
      show('mb-supervisor-phone-group', false); clear('mb-supervisor-phone');
      setLbl('mb-monthly-income-label', 'Monthly Assistance / Unemployment / Savings ($0 if none)', 'Ingreso Mensual por Asistencia / Desempleo / Ahorros ($0 si ninguno)');
      if (incInput) incInput.placeholder = '0';
      if (incHint) {
        incHint.textContent = isEs ? 'Ingrese 0 si depende de ahorros u otro miembro del hogar.' : 'Enter 0 if relying on savings or another household member.';
        incHint.style.display = 'block';
      }
      if (otherHint) {
        otherHint.textContent = isEs ? 'Beneficios por desempleo, ahorros o ayuda familiar.' : 'Unemployment benefits, savings draw, or family support.';
        otherHint.style.display = 'block';
      }
    } else if (status === 'Retired') {
      show('mb-employer-group', true);
      show('mb-employer-address-group', true);
      show('mb-job-title-group', true);
      show('mb-emp-start-date-group', true);
      show('mb-emp-duration-group', true);
      show('mb-supervisor-name-group', false); clear('mb-supervisor-name');
      show('mb-supervisor-phone-group', false); clear('mb-supervisor-phone');
      setLbl('mb-employer-label', 'Retirement / Pension Source (Optional)', 'Fuente de Jubilación / Pensión (Opcional)');
      setLbl('mb-employer-address-label', 'Former Employer / Agency Address (Optional)', 'Dirección de Ex Empleador / Agencia (Opcional)');
      setLbl('mb-job-title-label', 'Former Job Title (Optional)', 'Cargo Anterior (Opcional)');
      setLbl('mb-emp-start-date-label', 'Retirement Start Date (Optional)', 'Fecha de Retiro (Opcional)');
      setLbl('mb-emp-duration-label', 'Years Retired (Optional)', 'Años Retirado (Opcional)');
      setLbl('mb-monthly-income-label', 'Monthly Retirement / Pension / Benefit Income ($)', 'Ingreso Mensual de Jubilación / Pensión ($)');
      if (incInput) incInput.placeholder = '2800';
      if (incHint) { incHint.textContent = isEs ? 'Seguro Social, pensión o retiro.' : 'Social Security, pension, or retirement draw.'; incHint.style.display = 'block'; }
      if (otherHint) { otherHint.style.display = 'none'; }
    } else if (status === 'Student') {
      show('mb-employer-group', true);
      show('mb-employer-address-group', true);
      show('mb-job-title-group', true);
      show('mb-emp-start-date-group', true);
      show('mb-emp-duration-group', true);
      show('mb-supervisor-name-group', false); clear('mb-supervisor-name');
      show('mb-supervisor-phone-group', false); clear('mb-supervisor-phone');
      setLbl('mb-employer-label', 'School / Institution Name (Optional)', 'Escuela / Institución (Opcional)');
      setLbl('mb-employer-address-label', 'Institution Address (Optional)', 'Dirección de la Institución (Opcional)');
      setLbl('mb-job-title-label', 'Program / Field of Study (Optional)', 'Programa / Campo de Estudio (Opcional)');
      setLbl('mb-emp-start-date-label', 'Enrollment Start Date (Optional)', 'Fecha de Inicio (Opcional)');
      setLbl('mb-emp-duration-label', 'Years at Institution (Optional)', 'Años en la Institución (Opcional)');
      setLbl('mb-monthly-income-label', 'Monthly Income / Aid / Support ($0 if none)', 'Ingreso / Ayuda / Apoyo Mensual ($0 si ninguno)');
      if (incInput) incInput.placeholder = '0';
      if (incHint) { incHint.textContent = isEs ? 'Ingrese 0 si cuenta con beca o respaldo familiar.' : 'Enter 0 if supported by scholarships, savings, or family.'; incHint.style.display = 'block'; }
      if (otherHint) { otherHint.style.display = 'none'; }
    } else if (status === 'Self-Employed') {
      show('mb-employer-group', true);
      show('mb-employer-address-group', true);
      show('mb-job-title-group', true);
      show('mb-emp-start-date-group', true);
      show('mb-emp-duration-group', true);
      show('mb-supervisor-name-group', false); clear('mb-supervisor-name');
      show('mb-supervisor-phone-group', false); clear('mb-supervisor-phone');
      setLbl('mb-employer-label', 'Business / Trade Name', 'Nombre del Negocio');
      setLbl('mb-employer-address-label', 'Business Address (Optional)', 'Dirección del Negocio (Opcional)');
      setLbl('mb-job-title-label', 'Your Role / Occupation', 'Su Rol / Ocupación');
      setLbl('mb-emp-start-date-label', 'Business Start Date (Optional)', 'Fecha de Inicio del Negocio (Opcional)');
      setLbl('mb-emp-duration-label', 'Time in Business', 'Tiempo en el Negocio');
      setLbl('mb-monthly-income-label', 'Gross Monthly Business Income ($)', 'Ingreso Bruto Mensual del Negocio ($)');
      if (incInput) incInput.placeholder = '4500';
      if (incHint) { incHint.style.display = 'none'; }
      if (otherHint) { otherHint.style.display = 'none'; }
    } else if (status === 'Fixed Income / Benefits' || status === 'Other') {
      show('mb-employer-group', true);
      show('mb-employer-address-group', true);
      show('mb-job-title-group', true);
      show('mb-emp-start-date-group', true);
      show('mb-emp-duration-group', true);
      show('mb-supervisor-name-group', false); clear('mb-supervisor-name');
      show('mb-supervisor-phone-group', false); clear('mb-supervisor-phone');
      setLbl('mb-employer-label', 'Income / Benefit Source (Optional)', 'Fuente de Ingreso / Beneficio (Opcional)');
      setLbl('mb-employer-address-label', 'Source / Agency Address (Optional)', 'Dirección de la Fuente / Agencia (Opcional)');
      setLbl('mb-job-title-label', 'Benefit / Income Type (Optional)', 'Tipo de Beneficio o Ingreso (Opcional)');
      setLbl('mb-emp-start-date-label', 'Benefit Start Date (Optional)', 'Fecha de Inicio (Opcional)');
      setLbl('mb-emp-duration-label', 'Duration Receiving Income (Optional)', 'Tiempo Recibiendo el Ingreso (Opcional)');
      setLbl('mb-monthly-income-label', 'Monthly Gross Income ($)', 'Ingreso Bruto Mensual ($)');
      if (incInput) incInput.placeholder = '2500';
      if (incHint) { incHint.style.display = 'none'; }
      if (otherHint) { otherHint.style.display = 'none'; }
    } else {
      show('mb-employer-group', true);
      show('mb-employer-address-group', true);
      show('mb-job-title-group', true);
      show('mb-emp-start-date-group', true);
      show('mb-emp-duration-group', true);
      show('mb-supervisor-name-group', true);
      show('mb-supervisor-phone-group', true);
      setLbl('mb-employer-label', t('fEmployer'), t('fEmployer'));
      setLbl('mb-employer-address-label', t('fEmployerAddress'), t('fEmployerAddress'));
      setLbl('mb-job-title-label', t('fJobTitle'), t('fJobTitle'));
      setLbl('mb-emp-start-date-label', t('fEmpStartDate'), t('fEmpStartDate'));
      setLbl('mb-emp-duration-label', t('fEmpDuration'), t('fEmpDuration'));
      setLbl('mb-monthly-income-label', t('fMonthlyIncome'), t('fMonthlyIncome'));
      if (incInput) incInput.placeholder = '5000';
      if (incHint) { incHint.style.display = 'none'; }
      if (otherHint) { otherHint.style.display = 'none'; }
    }
  }

  async function compressImageFile(file) {
    if (!file || !/^image\/(jpeg|jpg|png|webp)$/i.test(file.type) || file.size < 350 * 1024) {
      return file;
    }
    return new Promise((resolve) => {
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        try {
          const maxDim = 1800;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (!w || !h) { URL.revokeObjectURL(objUrl); return resolve(file); }
          if (w > maxDim || h > maxDim) {
            if (w >= h) { h = Math.round(h * (maxDim / w)); w = maxDim; }
            else { w = Math.round(w * (maxDim / h)); h = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) { URL.revokeObjectURL(objUrl); return resolve(file); }
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob((blob) => {
            URL.revokeObjectURL(objUrl);
            if (!blob || blob.size >= file.size) return resolve(file);
            const cleanName = (file.name || 'upload').replace(/\.[^.]+$/, '') + '.jpg';
            resolve(new File([blob], cleanName, { type: 'image/jpeg' }));
          }, 'image/jpeg', 0.84);
        } catch {
          URL.revokeObjectURL(objUrl);
          resolve(file);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve(file);
      };
      img.src = objUrl;
    });
  }

  function formatFileSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderDocsList() {
    const grid = document.getElementById('doc-slots-grid');
    if (!grid) return;
    grid.innerHTML = '';
    DOC_SLOTS.forEach((slot) => {
      const matched = uploadedDocs.filter((d) => {
        const dSide = (d.metadata && d.metadata.doc_side) || d.doc_side || null;
        if (slot.side) return d.doc_type === slot.docType && dSide === slot.side;
        return d.doc_type === slot.docType && !dSide;
      });
      const card = document.createElement('div');
      card.className = 'doc-slot-card' + (matched.length ? ' has-files' : '');
      const label = currentLang === 'es' ? slot.titleEs : slot.title;
      const sub = currentLang === 'es' ? slot.subEs : slot.sub;
      const badgeText = matched.length ? `${matched.length} ${t('attachedCount')}` : t('optBadge');
      const browseLabel = matched.length ? t('addMoreFile') : t('browseFile');

      const filesHtml = matched.length
        ? `<div class="doc-slot-files">${matched.map((d) => {
            const fname = escapeHtml(d.original_file_name || d.name || 'Document');
            const sizeBytes = d.file_size || d.file_size_bytes || d.size;
            const kindLabel = escapeHtml(String(d.doc_type || '').replace(/_/g, ' '));
            const metaSub = sizeBytes ? formatFileSize(sizeBytes) : kindLabel;
            const thumb = d.previewUrl
              ? `<img src="${escapeHtml(d.previewUrl)}" alt="" class="doc-slot-thumb">`
              : `<div class="doc-slot-pdf-icon"><i class="fas fa-file-alt"></i></div>`;
            return `<div class="doc-slot-file-row">${thumb}<div class="doc-slot-file-meta"><div class="doc-slot-file-name">${fname}</div><div class="doc-slot-file-size">${escapeHtml(metaSub)}</div></div><i class="fas fa-check-circle" style="color:var(--success);font-size:15px;flex-shrink:0;" aria-hidden="true"></i></div>`;
          }).join('')}</div>`
        : '';

      card.innerHTML = `
        <div class="doc-slot-head">
          <div>
            <div class="doc-slot-title"><i class="fas ${slot.icon}"></i> <span>${escapeHtml(label)}</span></div>
            <div class="doc-slot-sub">${escapeHtml(sub)}</div>
          </div>
          <span class="doc-slot-badge">${escapeHtml(badgeText)}</span>
        </div>
        ${filesHtml}
        <div class="doc-slot-actions">
          <button type="button" class="doc-slot-btn" data-slot-key="${slot.key}" data-mode="browse"><i class="fas fa-folder-open"></i> ${escapeHtml(browseLabel)}</button>
          <button type="button" class="doc-slot-btn doc-slot-btn--cam" data-slot-key="${slot.key}" data-mode="camera"><i class="fas fa-camera"></i> ${escapeHtml(t('takePhoto'))}</button>
        </div>
      `;
      grid.appendChild(card);
    });
  }

  function renderSummaryItemsHtml(items) {
    return items.map((it) =>
      `<div class="summary-item"><div class="summary-label">${escapeHtml(it.l)}</div><div class="summary-value">${escapeHtml(it.v)}</div></div>`
    ).join('');
  }

  function renderMethodASummary(profile) {
    const grid = document.getElementById('method-a-grid');
    if (!grid) return;
    const p = profile || {};
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const items = [
      { l: t('summaryName'), v: (pageData && pageData.applicant_name) || '—' },
      { l: t('summaryDob'), v: p.dob || '—' },
      { l: t('summarySsn'), v: pageData && pageData.has_ssn ? `${t('providedOnFile')} (•••-••-${pageData.ssn_last4 || '****'})` : '—' },
      { l: t('summaryAddress'), v: p.current_address || '—' },
    ];
    if (isSupporter) {
      if (p.housing_status) items.push({ l: t('summaryHousing'), v: p.housing_status });
    } else if (p.current_landlord_name) {
      items.push({ l: t('summaryLandlord'), v: p.current_landlord_name });
    }
    items.push({ l: t('summaryEmp'), v: [p.employment_status, p.employer].filter(Boolean).join(' — ') || '—' });
    if (p.monthly_income !== undefined && p.monthly_income !== null && p.monthly_income !== '') {
      items.push({ l: t('summaryMonthly'), v: '$' + Number(String(p.monthly_income).replace(/[^0-9.]/g, '') || 0).toLocaleString() });
    }
    if (p.other_income && Number(String(p.other_income).replace(/[^0-9.]/g, '')) > 0) {
      items.push({ l: t('summaryOther'), v: '$' + Number(String(p.other_income).replace(/[^0-9.]/g, '')).toLocaleString() });
    }

    grid.innerHTML = `
      <div class="summary-group summary-group--full" style="cursor:default;">
        <div class="summary-header">
          <span><i class="fas fa-user-check"></i> ${escapeHtml(t('summarySubmitted'))}</span>
        </div>
        <div class="summary-content">${renderSummaryItemsHtml(items)}</div>
      </div>
    `;
  }

  function renderMethodBReview() {
    const grid = document.getElementById('mb-review-grid');
    if (!grid) return;
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const fullName = [val('mb-first-name'), val('mb-last-name')].filter(Boolean).join(' ') || pageData?.applicant_name || '—';
    const ssnMode = getSelectedSsnMode();
    let idStatus = '—';
    if (pageData?.has_ssn) {
      idStatus = `${t('providedOnFile')} (•••-••-${pageData.ssn_last4 || '****'})`;
    } else if (ssnMode === 'alternative_id') {
      idStatus = [val('mb-id-type'), val('mb-id-number') ? '•••' + val('mb-id-number').slice(-4) : ''].filter(Boolean).join(' — ') || '—';
    } else if (val('mb-ssn')) {
      idStatus = `SSN •••-••-${val('mb-ssn').slice(-4)}`;
    }

    const monthlyNum = Number(String(val('mb-monthly-income')).replace(/[^0-9.]/g, '') || 0);
    const otherNum = Number(String(val('mb-other-income')).replace(/[^0-9.]/g, '') || 0);
    const editTxt = escapeHtml(t('summaryEdit'));

    const step1Items = [
      { l: t('summaryName'), v: fullName },
      { l: t('summaryPhone'), v: val('mb-phone') || '—' },
      { l: t('summaryDob'), v: val('mb-dob') || '—' },
      { l: t('summarySsn'), v: idStatus },
    ];

    const step2Items = [
      { l: t('summaryAddress'), v: val('mb-address') || '—' },
      { l: t('summaryHousing'), v: val('mb-housing-status') || '—' },
    ];
    if (!isSupporter && val('mb-landlord-name')) {
      step2Items.push({ l: t('summaryLandlord'), v: val('mb-landlord-name') });
    }
    if (!isSupporter && val('mb-reason-leaving')) {
      step2Items.push({ l: t('summaryReason'), v: val('mb-reason-leaving') });
    }

    const step3Items = [
      { l: t('summaryEmp'), v: [val('mb-emp-status'), val('mb-employer')].filter(Boolean).join(' — ') || '—' },
      { l: t('summaryMonthly'), v: val('mb-monthly-income') !== '' ? '$' + monthlyNum.toLocaleString() : '—' },
    ];
    if (otherNum > 0) {
      step3Items.push({ l: t('summaryOther'), v: '$' + otherNum.toLocaleString() });
    }
    step3Items.push({
      l: t('summaryDocs'),
      v: uploadedDocs.length
        ? (currentLang === 'es' ? `${uploadedDocs.length} archivo(s) adjunto(s)` : `${uploadedDocs.length} file(s) attached`)
        : (currentLang === 'es' ? 'Ninguno adjunto aún' : 'None uploaded yet'),
    });

    grid.innerHTML = `
      <div class="summary-group" data-jump-step="1" role="button" tabindex="0">
        <div class="summary-header">
          <span><i class="fas fa-user"></i> ${escapeHtml(t('summaryGroup1'))}</span>
          <span class="summary-edit-btn"><i class="fas fa-pencil-alt"></i> ${editTxt}</span>
        </div>
        <div class="summary-content">${renderSummaryItemsHtml(step1Items)}</div>
      </div>
      <div class="summary-group" data-jump-step="2" role="button" tabindex="0">
        <div class="summary-header">
          <span><i class="fas fa-map-marker-alt"></i> ${escapeHtml(t('summaryGroup2'))}</span>
          <span class="summary-edit-btn"><i class="fas fa-pencil-alt"></i> ${editTxt}</span>
        </div>
        <div class="summary-content">${renderSummaryItemsHtml(step2Items)}</div>
      </div>
      <div class="summary-group summary-group--full" data-jump-step="3" role="button" tabindex="0">
        <div class="summary-header">
          <span><i class="fas fa-briefcase"></i> ${escapeHtml(t('summaryGroup3'))}</span>
          <span class="summary-edit-btn"><i class="fas fa-pencil-alt"></i> ${editTxt}</span>
        </div>
        <div class="summary-content">${renderSummaryItemsHtml(step3Items)}</div>
      </div>
    `;
  }

  function applyTranslations() {
    document.documentElement.lang = currentLang;
    const langBtnLabel = document.getElementById('lang-toggle-label');
    if (langBtnLabel) langBtnLabel.textContent = currentLang === 'en' ? 'Español' : 'English';

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (!k || !t(k)) return;
      if (k === 'inboxTip') {
        el.innerHTML = t(k);
      } else {
        el.textContent = t(k);
      }
    });

    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const step2PillLabel = document.getElementById('pstep-2-label');
    const step2Heading = document.getElementById('step2-heading');
    if (step2PillLabel) step2PillLabel.textContent = isSupporter ? t('stepLabel2Supporter') : t('stepLabel2');
    if (step2Heading) step2Heading.textContent = isSupporter ? t('step2HeadingSupporter') : t('step2Heading');

    if (!pageData) {
      updateConsentProgress();
      return;
    }

    const pill = document.getElementById('applicant-role-pill');
    const bannerTitle = document.getElementById('role-banner-title');
    const bannerDesc = document.getElementById('role-banner-desc');
    const roleDict = STR[currentLang].roleLabels;
    const roleTitleDict = STR[currentLang].roleTitles;
    const bannerDict = STR[currentLang].roleBanners;
    if (pill) {
      pill.textContent = roleDict[applicantRole] || roleDict.co_applicant;
      pill.className = 'pcb-role-pill' + (applicantRole === 'guarantor' ? ' pcb-role-pill--guarantor' : applicantRole === 'co_signer' ? ' pcb-role-pill--cosigner' : '');
    }
    if (bannerTitle) bannerTitle.textContent = roleTitleDict[applicantRole] || roleTitleDict.co_applicant;
    if (bannerDesc) bannerDesc.textContent = bannerDict[applicantRole] || bannerDict.co_applicant;

    const titleEl = document.getElementById('form-main-title');
    const subEl = document.getElementById('form-main-sub');
    if (titleEl) titleEl.textContent = isMethodB ? t('formTitleMethodB') : t('formTitleMethodA');
    if (subEl) subEl.textContent = isMethodB ? t('formSubMethodB') : t('formSubMethodA');

    const docsSub = document.getElementById('docs-sub');
    if (docsSub) docsSub.textContent = isMethodB ? t('docsSubMethodB') : t('docsSubMethodA');

    const fcraP1 = document.getElementById('fcra-p1');
    const chk2Desc = document.getElementById('chk2-desc');
    if (fcraP1) fcraP1.textContent = isSupporter ? t('fcraSupporterP1') : t('fcraOccupantP1');
    if (chk2Desc) chk2Desc.textContent = isSupporter ? t('chk2Supporter') : t('chk2Occupant');

    const chk1Desc = document.getElementById('chk1-desc');
    const applicantName = getDisplayedApplicantName();
    if (chk1Desc) {
      if (currentLang === 'es') {
        chk1Desc.innerHTML = `Confirmo que soy <strong id="chk-applicant-name">${escapeHtml(applicantName)}</strong> y que la información personal, residencial, laboral y financiera enviada bajo mi nombre es correcta.`;
      } else {
        chk1Desc.innerHTML = `I confirm that I am <strong id="chk-applicant-name">${escapeHtml(applicantName)}</strong> and that the personal, residential, employment, and financial details submitted under my name are accurate.`;
      }
    }

    const btnLabel = document.getElementById('btn-confirm-label');
    const btn = document.getElementById('btn-confirm-consent');
    if (btn && !btn.dataset.submitting && btnLabel) {
      btnLabel.textContent = isMethodB ? t('btnSubmitMethodB') : t('btnSubmitMethodA');
    }

    const ssnToggle = document.getElementById('mb-ssn-toggle');
    const ssnInput = document.getElementById('mb-ssn');
    if (ssnToggle && ssnInput) {
      const shown = ssnInput.type === 'text';
      const icon = ssnToggle.querySelector('i');
      if (icon) icon.className = shown ? 'fas fa-eye-slash' : 'fas fa-eye';
      ssnToggle.setAttribute('aria-label', shown ? t('hide') : t('show'));
      ssnToggle.title = shown ? t('hide') : t('show');
    }

    const ssnOnFile = document.getElementById('mb-ssn-onfile-text');
    if (ssnOnFile && pageData.has_ssn) {
      ssnOnFile.textContent = `${t('ssnOnFilePrefix')}${pageData.ssn_last4 || '****'})`;
    }

    const infoExp = document.getElementById('info-expires');
    if (infoExp && pageData.expires_at) infoExp.textContent = fmtDate(pageData.expires_at);

    syncSsnModeUi();
    syncMbHousingStatusUi();
    syncMbPriorHousingUi();
    syncMbEmploymentStatusUi();
    renderDocsList();
    renderMemberPaymentUi(pageData);
    if (!isMethodB) renderMethodASummary(pageData.profile);
    else if (currentStep === 4) renderMethodBReview();
    updateConsentProgress();
  }

  function getDisplayedApplicantName() {
    const fn = (document.getElementById('mb-first-name')?.value || '').trim();
    const ln = (document.getElementById('mb-last-name')?.value || '').trim();
    const combined = [fn, ln].filter(Boolean).join(' ');
    return combined || (pageData && pageData.applicant_name) || 'Applicant';
  }

  function syncDisplayedName() {
    const nm = getDisplayedApplicantName();
    const infoName = document.getElementById('info-applicant-name');
    if (infoName) infoName.textContent = nm;
    const chkName = document.getElementById('chk-applicant-name');
    if (chkName) chkName.textContent = nm;
  }

  function applyRoleFieldGating() {
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    document.querySelectorAll('.mb-occupant-only').forEach((el) => {
      el.style.display = isSupporter ? 'none' : '';
    });
    document.querySelectorAll('.mb-supporter-only').forEach((el) => {
      el.style.display = isSupporter ? '' : 'none';
    });
    syncPriorResidenceVisibility();
    syncDisclosureExplanations();
    syncMbHousingStatusUi();
    syncMbPriorHousingUi();
    syncMbEmploymentStatusUi();
  }

  function prefillMethodB(profile) {
    const p = profile || {};
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = String(v);
    };

    let initFirst = p.first_name || '';
    let initLast = p.last_name || '';
    if (!initFirst && pageData && pageData.applicant_name && pageData.applicant_name !== pageData.applicant_email) {
      const parts = String(pageData.applicant_name).trim().split(/\s+/);
      initFirst = parts[0] || '';
      initLast = parts.slice(1).join(' ');
    }

    const normalizedHousing = p.housing_status === 'Family' ? 'Living with Family' : p.housing_status;
    setVal('mb-first-name', initFirst);
    setVal('mb-last-name', initLast);
    setVal('mb-phone', p.phone ? formatPhoneInput(p.phone) : '');
    setVal('mb-dob', p.dob);
    if (p.ssn_mode === 'alternative_id') {
      const altRadio = document.querySelector('input[name="mb-ssn-mode"][value="alternative_id"]');
      if (altRadio) altRadio.checked = true;
    }
    setVal('mb-id-type', p.government_id_type);
    setVal('mb-id-number', p.government_id_number);
    setVal('mb-address', p.current_address);
    setVal('mb-housing-status', normalizedHousing);
    setVal('mb-residency-duration', p.residency_duration);
    setVal('mb-current-rent', p.current_rent_amount);
    setVal('mb-landlord-name', p.current_landlord_name);
    setVal('mb-landlord-phone', p.landlord_phone ? formatPhoneInput(p.landlord_phone) : '');
    setVal('mb-reason-leaving', p.reason_for_leaving);
    setVal('mb-prev-housing-status', p.previous_housing_status === 'Family' ? 'Living with Family' : p.previous_housing_status);
    setVal('mb-prev-address', p.previous_address);
    setVal('mb-prev-res-duration', p.previous_residency_duration);
    setVal('mb-prev-landlord-name', p.previous_landlord_name);
    setVal('mb-prev-landlord-phone', p.previous_landlord_phone ? formatPhoneInput(p.previous_landlord_phone) : '');
    setVal('mb-emp-status', p.employment_status);
    setVal('mb-employer', p.employer);
    setVal('mb-employer-address', p.employer_address);
    setVal('mb-job-title', p.job_title);
    setVal('mb-emp-start-date', p.employment_start_date);
    setVal('mb-emp-duration', p.employment_duration);
    setVal('mb-supervisor-name', p.supervisor_name);
    setVal('mb-supervisor-phone', p.supervisor_phone ? formatPhoneInput(p.supervisor_phone) : '');
    setVal('mb-monthly-income', p.monthly_income);
    setVal('mb-other-income', p.other_income);
    setVal('mb-support-notes', p.financial_support_notes);
    setVal('mb-ref1-name', p.reference_1_name);
    setVal('mb-ref1-phone', p.reference_1_phone ? formatPhoneInput(p.reference_1_phone) : '');
    setVal('mb-ref1-rel', p.reference_1_relationship);
    setVal('mb-emerg-name', p.emergency_contact_name);
    setVal('mb-emerg-phone', p.emergency_contact_phone ? formatPhoneInput(p.emergency_contact_phone) : '');
    setVal('mb-emerg-rel', p.emergency_contact_relationship);
    setVal('mb-bankruptcy-explain', p.bankruptcy_explanation);
    setVal('mb-criminal-explain', p.criminal_history_explanation);

    const priorChk = document.getElementById('mb-less-than-24mo');
    if (priorChk && (p.previous_address || p.previous_landlord_name || shouldAutoShowPriorRes(p.residency_duration))) {
      priorChk.checked = true;
    }

    const evictedVal = p.ever_evicted ? 'yes' : 'no';
    const evictedRadio = document.querySelector(`input[name="mb-ever-evicted"][value="${evictedVal}"]`);
    if (evictedRadio) evictedRadio.checked = true;

    const bankVal = p.has_bankruptcy ? 'yes' : 'no';
    const bankRadio = document.querySelector(`input[name="mb-has-bankruptcy"][value="${bankVal}"]`);
    if (bankRadio) bankRadio.checked = true;

    const crimVal = p.has_criminal_history ? 'yes' : 'no';
    const crimRadio = document.querySelector(`input[name="mb-has-criminal"][value="${crimVal}"]`);
    if (crimRadio) crimRadio.checked = true;

    syncPriorResidenceVisibility();
    syncDisclosureExplanations();
    syncMbHousingStatusUi();
    syncMbPriorHousingUi();
    syncMbEmploymentStatusUi();
    syncSsnModeUi();

    if (pageData && pageData.has_ssn) {
      document.getElementById('mb-ssn-onfile').style.display = 'flex';
      document.getElementById('mb-ssn-input-wrap').style.display = 'none';
      const star = document.getElementById('mb-ssn-star');
      if (star) star.style.display = 'none';
      const modeGroup = document.getElementById('mb-ssn-mode-group');
      if (modeGroup) modeGroup.style.display = 'none';
    }
  }

  function clearInvalidMarks() {
    document.querySelectorAll('.input-invalid, .is-invalid, .error').forEach((el) => {
      el.classList.remove('input-invalid', 'is-invalid', 'error');
    });
    document.querySelectorAll('.form-group .error-message').forEach((el) => {
      el.style.display = 'none';
    });
    ['step-error-1', 'step-error-2', 'step-error-3', 'step-error', 'consent-error'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
  }

  function markInvalidField(id, msg) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('input-invalid', 'is-invalid', 'error');
      const grp = el.closest('.form-group');
      const errMsg = grp ? grp.querySelector('.error-message') : null;
      if (errMsg) {
        if (errMsg.id === 'mb-ssn-err' && msg) errMsg.textContent = msg;
        errMsg.style.display = 'block';
      }
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      el.focus({ preventScroll: true });
    }
    return msg;
  }

  function validateWizardStep(stepNum) {
    clearInvalidMarks();
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';

    if (stepNum === 1) {
      if (!val('mb-first-name')) return markInvalidField('mb-first-name', t('errMissingFirstName'));
      if (!val('mb-last-name')) return markInvalidField('mb-last-name', t('errMissingLastName'));
      const dob = val('mb-dob');
      const age = ageInYears(dob);
      if (!dob || age === null || age < 18 || age > 120) {
        return markInvalidField('mb-dob', t('errInvalidDob'));
      }
      if (!(pageData && pageData.has_ssn)) {
        const ssnMode = getSelectedSsnMode();
        if (ssnMode === 'alternative_id') {
          if (!val('mb-id-type') || !val('mb-id-number')) {
            return markInvalidField(!val('mb-id-type') ? 'mb-id-type' : 'mb-id-number', t('errMissingAltId'));
          }
        } else {
          const d4 = val('mb-ssn').replace(/\D/g, '');
          if (d4.length !== 4 || d4 === '0000') {
            return markInvalidField('mb-ssn', t('errMissingLast4'));
          }
        }
      }
    }

    if (stepNum === 2) {
      if (!val('mb-address')) return markInvalidField('mb-address', t('errMissingAddress'));
      if (!val('mb-housing-status')) return markInvalidField('mb-housing-status', t('errMissingHousing'));
      if (!isSupporter) {
        const hasBankruptcy = document.querySelector('input[name="mb-has-bankruptcy"]:checked')?.value === 'yes';
        const hasCriminal = document.querySelector('input[name="mb-has-criminal"]:checked')?.value === 'yes';
        if (hasBankruptcy && !val('mb-bankruptcy-explain')) {
          return markInvalidField('mb-bankruptcy-explain', t('errMissingBankruptcyExplain'));
        }
        if (hasCriminal && !val('mb-criminal-explain')) {
          return markInvalidField('mb-criminal-explain', t('errMissingCriminalExplain'));
        }
      }
    }

    if (stepNum === 3) {
      if (!val('mb-emp-status')) return markInvalidField('mb-emp-status', t('errMissingEmp'));
      const monthlyIncome = val('mb-monthly-income');
      if (monthlyIncome === '' || Number.isNaN(Number(monthlyIncome)) || Number(monthlyIncome) < 0) {
        return markInvalidField('mb-monthly-income', t('errMissingIncome'));
      }
    }

    return '';
  }

  function collectAndValidateMethodB() {
    for (let s = 1; s <= 3; s++) {
      const err = validateWizardStep(s);
      if (err) {
        return { error: err, invalidStep: s };
      }
    }

    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const isSupporter = applicantRole === 'guarantor' || applicantRole === 'co_signer';
    const ssnMode = getSelectedSsnMode();
    const ssnDigits = (!(pageData && pageData.has_ssn) && ssnMode !== 'alternative_id')
      ? val('mb-ssn').replace(/\D/g, '')
      : '';

    const hasBankruptcy = !isSupporter && document.querySelector('input[name="mb-has-bankruptcy"]:checked')?.value === 'yes';
    const hasCriminal = !isSupporter && document.querySelector('input[name="mb-has-criminal"]:checked')?.value === 'yes';

    const profile = {
      first_name: val('mb-first-name'),
      last_name: val('mb-last-name'),
      phone: val('mb-phone'),
      dob: val('mb-dob'),
      ssn_mode: ssnMode,
      government_id_type: val('mb-id-type'),
      government_id_number: val('mb-id-number'),
      current_address: val('mb-address'),
      housing_status: val('mb-housing-status'),
      employment_status: val('mb-emp-status'),
      employer: val('mb-employer'),
      employer_address: val('mb-employer-address'),
      job_title: val('mb-job-title'),
      employment_start_date: val('mb-emp-start-date'),
      employment_duration: val('mb-emp-duration'),
      supervisor_name: val('mb-supervisor-name'),
      supervisor_phone: val('mb-supervisor-phone'),
      monthly_income: val('mb-monthly-income'),
      other_income: val('mb-other-income'),
      reference_1_name: val('mb-ref1-name'),
      reference_1_phone: val('mb-ref1-phone'),
      reference_1_relationship: val('mb-ref1-rel'),
      emergency_contact_name: val('mb-emerg-name'),
      emergency_contact_phone: val('mb-emerg-phone'),
      emergency_contact_relationship: val('mb-emerg-rel'),
    };
    if (ssnDigits) profile.ssn = ssnDigits;

    if (isSupporter) {
      profile.financial_support_notes = val('mb-support-notes');
    } else {
      profile.residency_duration = val('mb-residency-duration');
      profile.current_rent_amount = val('mb-current-rent');
      profile.current_landlord_name = val('mb-landlord-name');
      profile.landlord_phone = val('mb-landlord-phone');
      profile.reason_for_leaving = val('mb-reason-leaving');
      if (isSyncMode && val('mb-prev-housing-status')) {
        profile.previous_housing_status = val('mb-prev-housing-status');
      }
      profile.previous_address = val('mb-prev-address');
      profile.previous_residency_duration = val('mb-prev-res-duration');
      profile.previous_landlord_name = val('mb-prev-landlord-name');
      profile.previous_landlord_phone = val('mb-prev-landlord-phone');
      profile.ever_evicted = document.querySelector('input[name="mb-ever-evicted"]:checked')?.value === 'yes';
      profile.has_bankruptcy = hasBankruptcy;
      if (hasBankruptcy) profile.bankruptcy_explanation = val('mb-bankruptcy-explain');
      profile.has_criminal_history = hasCriminal;
      if (hasCriminal) profile.criminal_history_explanation = val('mb-criminal-explain');
    }

    return { profile };
  }

  function showStepAlert(stepNum, msg) {
    const box = document.getElementById(`step-error-${stepNum}`) || document.getElementById('step-error');
    if (box && msg) {
      box.textContent = msg;
      box.style.display = 'block';
    }
  }

  function goToStep(stepNum, options) {
    const opts = options || {};
    const prevStep = currentStep;
    const target = isMethodB ? Math.max(1, Math.min(4, Number(stepNum) || 1)) : 4;
    currentStep = target;

    ['step-error-1', 'step-error-2', 'step-error-3', 'step-error', 'consent-error'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    for (let s = 1; s <= 4; s++) {
      const pane = document.getElementById('pane-step-' + s);
      if (pane) {
        pane.classList.toggle('active', s === target);
        pane.classList.toggle('slide-back', s === target && target < prevStep);
      }

      const pill = document.getElementById('pstep-' + s);
      if (pill) {
        const clickable = isMethodB && s !== target;
        pill.classList.toggle('active', s === target);
        pill.classList.toggle('completed', isMethodB && s < target);
        pill.classList.toggle('clickable-step', clickable);
        if (clickable) {
          pill.setAttribute('role', 'button');
          pill.setAttribute('tabindex', '0');
        } else {
          pill.removeAttribute('role');
          pill.removeAttribute('tabindex');
        }
      }
    }

    const prevBtn4 = document.getElementById('btn-step-prev');
    if (prevBtn4) prevBtn4.style.display = isMethodB ? 'inline-flex' : 'none';

    if (target === 4) {
      if (isMethodB) {
        renderMethodBReview();
        renderDocsList();
      }
      renderMemberPaymentUi(pageData || {});
    }

    updateConsentProgress();

    if (opts.scroll) {
      const anchor = (isMethodB && document.getElementById('consent-progress-wrap')) || document.getElementById('main-content');
      if (anchor && typeof anchor.scrollIntoView === 'function') {
        anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  function bindGeoapifyAddress() {
    const input = document.getElementById('mb-address');
    const dropdown = document.getElementById('mb-address-dropdown');
    const apiKey = typeof CONFIG !== 'undefined' ? (CONFIG.GEOAPIFY_API_KEY || '') : '';
    if (!input || !dropdown || !apiKey) return;

    let debounceTimer = null;
    input.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      const q = input.value.trim();
      if (q.length < 4) {
        dropdown.style.display = 'none';
        dropdown.innerHTML = '';
        return;
      }
      debounceTimer = setTimeout(async () => {
        try {
          const url = `https://api.geoapify.com/v1/geocode/autocomplete?text=${encodeURIComponent(q)}&filter=countrycode:us&limit=5&apiKey=${encodeURIComponent(apiKey)}`;
          const res = await fetch(url);
          if (!res.ok) return;
          const json = await res.json();
          const features = Array.isArray(json.features) ? json.features : [];
          if (!features.length) {
            dropdown.style.display = 'none';
            return;
          }
          dropdown.innerHTML = '';
          features.forEach((f) => {
            const addr = f?.properties?.formatted || '';
            if (!addr) return;
            const item = document.createElement('div');
            item.className = 'addr-opt';
            item.setAttribute('role', 'option');
            item.tabIndex = 0;
            item.textContent = addr;
            const pickAddr = () => {
              input.value = addr;
              input.classList.remove('input-invalid', 'is-invalid', 'error');
              const grp = input.closest('.form-group');
              const errMsg = grp ? grp.querySelector('.error-message') : null;
              if (errMsg) errMsg.style.display = 'none';
              dropdown.style.display = 'none';
              dropdown.innerHTML = '';
              saveDraft(consentToken);
              updateConsentProgress();
            };
            item.addEventListener('click', pickAddr);
            item.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                pickAddr();
              }
            });
            dropdown.appendChild(item);
          });
          dropdown.style.display = dropdown.children.length ? 'block' : 'none';
        } catch (_) {}
      }, 320);
    });

    document.addEventListener('click', (e) => {
      if (e.target !== input && !dropdown.contains(e.target)) {
        dropdown.style.display = 'none';
      }
    });
  }

  function bindUploader() {
    const grid = document.getElementById('doc-slots-grid');
    const fileInput = document.getElementById('doc-file-input');
    const statusEl = document.getElementById('doc-upload-status');
    if (!grid || !fileInput) return;

    let activeSlot = DOC_SLOTS[0];
    renderDocsList();

    grid.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-slot-key]');
      if (!btn || btn.disabled) return;
      const found = DOC_SLOTS.find((s) => s.key === btn.dataset.slotKey);
      if (!found) return;
      activeSlot = found;
      if (btn.dataset.mode === 'camera') {
        fileInput.setAttribute('accept', 'image/*');
        fileInput.setAttribute('capture', 'environment');
      } else {
        fileInput.setAttribute('accept', '.pdf,.jpg,.jpeg,.png,.webp,image/*,application/pdf');
        fileInput.removeAttribute('capture');
      }
      fileInput.value = '';
      fileInput.click();
    });

    fileInput.addEventListener('change', async () => {
      const rawFile = fileInput.files && fileInput.files[0];
      if (!rawFile) return;

      const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
      if (!allowed.includes(rawFile.type)) {
        statusEl.className = 'co-doc-upload-status co-doc-upload-status--err';
        statusEl.textContent = currentLang === 'es'
          ? 'Tipo de archivo no compatible. Suba PDF, JPG, PNG o WEBP.'
          : 'Unsupported file type. Please upload PDF, JPG, PNG, or WEBP.';
        return;
      }
      if (rawFile.size > 15 * 1024 * 1024) {
        statusEl.className = 'co-doc-upload-status co-doc-upload-status--err';
        statusEl.textContent = currentLang === 'es'
          ? 'El archivo supera el límite de 15 MB.'
          : 'File exceeds 15 MB raw size limit.';
        return;
      }

      grid.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      statusEl.className = 'co-doc-upload-status';
      statusEl.textContent = t('uploading');

      try {
        const file = await compressImageFile(rawFile);
        const slot = activeSlot || DOC_SLOTS[5];
        const authField = isSyncMode ? { sync_token: syncTokenValue } : { consent_token: consentToken };

        const reqResp = await fetch(`${baseUrl}/request-upload-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({
            ...authField,
            file_name: file.name,
            file_type: file.type,
            doc_type: slot.docType,
            ...(slot.side ? { doc_side: slot.side } : {}),
          }),
        });
        const reqJson = await reqResp.json().catch(() => ({}));
        if (!reqResp.ok || !reqJson.signed_url) {
          throw new Error(reqJson.error || 'Could not initialize document upload.');
        }

        const putResp = await fetch(reqJson.signed_url, {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        if (!putResp.ok) {
          throw new Error('Storage upload failed. Please try again.');
        }

        const markResp = await fetch(`${baseUrl}/request-upload-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({
            action: 'mark_uploaded',
            document_id: reqJson.document_id,
            ...authField,
            file_size: file.size,
          }),
        });
        if (!markResp.ok) {
          throw new Error('Could not finalize uploaded document.');
        }

        const previewUrl = /^image\//.test(file.type) ? URL.createObjectURL(file) : '';
        uploadedDocs.unshift({
          id: reqJson.document_id,
          original_file_name: file.name,
          file_size: file.size,
          doc_type: slot.docType,
          doc_side: slot.side || null,
          previewUrl,
        });
        renderDocsList();
        if (currentStep === 4 && isMethodB) renderMethodBReview();
        statusEl.className = 'co-doc-upload-status co-doc-upload-status--ok';
        statusEl.textContent = t('uploadOk');
      } catch (err) {
        statusEl.className = 'co-doc-upload-status co-doc-upload-status--err';
        statusEl.textContent = err.message || 'Upload failed.';
      } finally {
        grid.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    });
  }

  async function init() {
    const langParam = new URLSearchParams(location.search).get('lang');
    if (langParam && langParam.toLowerCase().startsWith('es')) currentLang = 'es';

    const langBtn = document.getElementById('lang-toggle-btn');
    if (langBtn) {
      langBtn.addEventListener('click', () => {
        currentLang = currentLang === 'en' ? 'es' : 'en';
        applyTranslations();
      });
    }

    syncTokenValue = getSyncToken();
    isSyncMode = Boolean(syncTokenValue);
    const activeToken = isSyncMode ? syncTokenValue : getToken();
    consentToken = activeToken;

    if (!activeToken) {
      applyTranslations();
      showError(t('errMissingToken'), t('errMissingTokenDesc'));
      return;
    }

    baseUrl = typeof CONFIG !== 'undefined' && CONFIG.SUPABASE_URL
      ? CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1'
      : '';
    anonKey = typeof CONFIG !== 'undefined' ? (CONFIG.SUPABASE_ANON_KEY || '') : '';
    if (!baseUrl || !anonKey) {
      showError('Configuration Error', 'Unable to reach Choice Properties services. Please refresh and try again.');
      return;
    }

    let resp;
    let data;
    try {
      if (isSyncMode) {
        resp = await fetch(`${baseUrl}/household-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({ action: 'get_member_by_token', token: syncTokenValue }),
        });
        const syncJson = await resp.json();
        if (resp.ok && syncJson && syncJson.success && syncJson.member) {
          const m = syncJson.member;
          const sess = syncJson.session || {};
          data = {
            valid: true,
            app_id: 'PENDING-SUBMIT',
            property_address: sess.property_address || 'Rental Property',
            preferred_language: sess.preferred_language || 'en',
            primary_name: sess.primary_name || 'Primary Applicant',
            member_uid: m.member_uid,
            applicant_name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.email,
            applicant_email: m.email || '',
            applicant_type: m.applicant_type || 'co_applicant',
            applicant_role: m.role || 'Co-Applicant',
            submission_method: 'invited',
            info_completed: m.status === 'completed',
            household_payment_mode: sess.household_payment_mode || 'centralized',
            fee_payer_uid: sess.fee_payer_uid || 'primary',
            fee_payer_name: sess.fee_payer_name || sess.primary_name || 'Primary Applicant',
            fee_payer_email: sess.fee_payer_email || '',
            payment_preferences: m.payment_preferences || null,
            has_ssn: Boolean(m.ssn_last4),
            ssn_last4: m.ssn_last4 || null,
            profile: { first_name: m.first_name, last_name: m.last_name, email: m.email, phone: m.phone, ...(m.payload || {}) },
            documents: Array.isArray(syncJson.documents) ? syncJson.documents : [],
            expires_at: sess.expires_at,
            already_completed_sync: m.status === 'completed',
          };
        } else {
          data = syncJson;
        }
      } else {
        resp = await fetch(`${baseUrl}/confirm-co-applicant-screening?token=${encodeURIComponent(consentToken)}`, {
          method: 'GET',
          headers: { apikey: anonKey },
        });
        data = await resp.json();
      }
    } catch {
      showError('Connection Error', 'Could not connect to the verification server. Please check your connection and try again.');
      return;
    }

    if (!resp.ok || !data || !data.valid) {
      let portalHref = '/tenant/portal.html';
      if (data && data.already_consented && data.app_id) {
        portalHref = '/tenant/portal.html?app_id=' + encodeURIComponent(data.app_id)
          + (data.applicant_id ? '&applicant_id=' + encodeURIComponent(data.applicant_id) : '')
          + (data.applicant_email ? '&email=' + encodeURIComponent(data.applicant_email) : '');
      }
      showError(
        'Consent Link Invalid or Expired',
        (data && data.error) || 'This link has expired, was revoked, or has already been confirmed.',
        { portalHref }
      );
      return;
    }

    pageData = data;
    if (!langParam && data.preferred_language === 'es') currentLang = 'es';

    applicantRole = normalizeRole(data.applicant_type || data.applicant_role);
    isMethodB = isSyncMode ? true : (data.submission_method === 'invited' || data.info_completed === false);
    uploadedDocs = Array.isArray(data.documents) ? data.documents.slice() : [];

    const appId = data.app_id || '—';

    function renderSuccessScreen(payload, fallbackAppId) {
      clearDraftAndInputs(activeToken);
      const finalAppId = (payload && payload.app_id) || fallbackAppId;
      const successTitle = document.getElementById('success-title');
      const successMsg = document.getElementById('success-message');
      const portalLink = document.getElementById('success-portal-link');
      const actionsWrap = document.getElementById('success-actions');
      const propPill = document.getElementById('success-property-pill');
      const propText = document.getElementById('success-property-text');
      const refLabel = document.getElementById('success-ref-label');
      const refCode = document.getElementById('success-ref-code');
      const copyRefBtn = document.getElementById('success-copy-ref');
      const nextStepEl = document.getElementById('success-next-step');

      if (successTitle) {
        successTitle.textContent = isMethodB ? t('successTitle') : t('successTitleMethodA');
      }
      if (propPill && propText && data.property_address) {
        propText.textContent = data.property_address;
        propPill.style.display = 'inline-flex';
      }

      if (successMsg) {
        if (isSyncMode) {
          successMsg.textContent = currentLang === 'es'
            ? '¡Gracias! Sus datos confidenciales, documentos y consentimiento están guardados de forma segura. El solicitante principal ya puede enviar la solicitud del hogar.'
            : 'Thank you! Your private details, documents, and screening consent are securely saved. The primary applicant can now submit the household application.';
        } else {
          const subText = isMethodB ? t('successSub') : t('successSubMethodA');
          successMsg.innerHTML = `${escapeHtml(subText)} <strong id="success-app-id">${escapeHtml(finalAppId)}</strong>.`;
        }
      }

      if (refLabel && refCode) {
        refLabel.textContent = isSyncMode
          ? (currentLang === 'es' ? 'Estado de Sincronización' : 'Household Sync Status')
          : (currentLang === 'es' ? 'Referencia de Solicitud' : 'Application Reference');
        refCode.textContent = isSyncMode ? 'Household Sync Ready' : finalAppId;
      }
      if (copyRefBtn) {
        if (isSyncMode) {
          copyRefBtn.style.display = 'none';
        } else {
          copyRefBtn.style.display = 'inline-flex';
          copyRefBtn.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(finalAppId);
              const sp = copyRefBtn.querySelector('span');
              if (sp) {
                sp.textContent = t('copiedRef');
                setTimeout(() => { sp.textContent = t('copyRef'); }, 1800);
              }
            } catch (_) {}
          });
        }
      }

      if (nextStepEl) {
        if (isSyncMode) {
          nextStepEl.textContent = currentLang === 'es'
            ? 'No se creó una solicitud duplicada. Una vez que el solicitante principal envíe el formulario completo, su información se adjuntará automáticamente.'
            : 'No duplicate application was created. Once the primary applicant submits the household application, your details and documents attach automatically.';
        } else {
          nextStepEl.textContent = currentLang === 'es'
            ? 'Su expediente está actualizado. Cuando todos los miembros autoricen y se coordine la tarifa, la evaluación suele completarse en 24–48 horas.'
            : 'Your household application is updated. Once all household members authorize and fee coordination is complete, screening typically finishes within 24–48 hours.';
        }
      }

      if (portalLink) {
        if (isSyncMode) {
          portalLink.style.display = 'none';
        } else if (finalAppId !== '—') {
          const applicantIdParam = ((payload && payload.applicant_id) || data.applicant_id || '').trim();
          portalLink.href = '/tenant/portal.html?app_id=' + encodeURIComponent(finalAppId)
            + (applicantIdParam ? '&applicant_id=' + encodeURIComponent(applicantIdParam) : '')
            + (data.applicant_email ? '&email=' + encodeURIComponent(data.applicant_email) : '');
          portalLink.style.display = 'inline-flex';
          try { sessionStorage.setItem('pendingPortalAppId', finalAppId); } catch (_) {}
        }
      }

      if (isHandoffMode() && actionsWrap && !document.getElementById('handoff-return-btn')) {
        const retBtn = document.createElement('button');
        retBtn.type = 'button';
        retBtn.id = 'handoff-return-btn';
        retBtn.className = 'btn-new';
        retBtn.textContent = currentLang === 'es'
          ? 'Volver al Solicitante Principal (Datos Borrados)'
          : 'Return to Primary Applicant (Privacy Cleared)';
        retBtn.addEventListener('click', () => {
          clearDraftAndInputs(activeToken);
          if (window.history.length > 1) window.history.back();
          else window.location.href = isSyncMode ? '/apply/' : '/tenant/portal.html';
        });
        actionsWrap.prepend(retBtn);
      }

      showState('success');
    }

    if (data.already_completed_sync) {
      renderSuccessScreen({ app_id: appId }, appId);
      return;
    }

    document.getElementById('info-applicant-name').textContent = data.applicant_name || 'Applicant';
    document.getElementById('info-applicant-email').textContent = data.applicant_email || '—';
    document.getElementById('info-property').textContent = data.property_address || '—';
    document.getElementById('info-primary-name').textContent = data.primary_name || '—';
    document.getElementById('info-app-id').textContent = isSyncMode ? 'Ready to Submit' : appId;
    document.getElementById('info-expires').textContent = fmtDate(data.expires_at);

    document.getElementById('method-b-section').style.display = isMethodB ? '' : 'none';
    document.getElementById('method-a-summary-block').style.display = isMethodB ? 'none' : '';
    document.getElementById('mb-review-summary').style.display = isMethodB ? '' : 'none';

    if (isMethodB) {
      applyRoleFieldGating();
      prefillMethodB(data.profile);
      restoreDraft(activeToken);
      syncDisplayedName();
    } else {
      renderMethodASummary(data.profile);
    }

    renderMemberPaymentUi(data);
    renderDocsList();
    bindUploader();
    bindGeoapifyAddress();

    const ssnInput = document.getElementById('mb-ssn');
    const ssnToggle = document.getElementById('mb-ssn-toggle');
    if (ssnInput && ssnToggle) {
      ssnInput.addEventListener('input', () => {
        ssnInput.value = ssnInput.value.replace(/\D/g, '').slice(0, 4);
        ssnInput.classList.remove('input-invalid', 'is-invalid', 'error');
        const ssnErr = document.getElementById('mb-ssn-err');
        if (ssnErr) ssnErr.style.display = 'none';
        updateConsentProgress();
      });
      ssnToggle.addEventListener('click', () => {
        ssnInput.type = ssnInput.type === 'password' ? 'text' : 'password';
        const shown = ssnInput.type === 'text';
        const icon = ssnToggle.querySelector('i');
        if (icon) icon.className = shown ? 'fas fa-eye-slash' : 'fas fa-eye';
        ssnToggle.setAttribute('aria-label', shown ? t('hide') : t('show'));
        ssnToggle.title = shown ? t('hide') : t('show');
      });
    }

    PHONE_FIELD_IDS.forEach((pid) => {
      const pEl = document.getElementById(pid);
      if (pEl) {
        pEl.addEventListener('blur', () => {
          if (pEl.value) pEl.value = formatPhoneInput(pEl.value);
        });
      }
    });

    document.querySelectorAll('input[name="mb-ssn-mode"]').forEach((r) => {
      r.addEventListener('change', () => { syncSsnModeUi(); updateConsentProgress(); });
    });
    document.querySelectorAll('input[name="mb-has-bankruptcy"], input[name="mb-has-criminal"]').forEach((r) => {
      r.addEventListener('change', syncDisclosureExplanations);
    });
    document.getElementById('mb-less-than-24mo')?.addEventListener('change', () => {
      syncPriorResidenceVisibility();
      saveDraft(activeToken);
    });
    document.getElementById('mb-residency-duration')?.addEventListener('blur', (e) => {
      const chk = document.getElementById('mb-less-than-24mo');
      if (chk && !chk.checked && shouldAutoShowPriorRes(e.target.value)) {
        chk.checked = true;
        syncPriorResidenceVisibility();
      }
    });
    document.getElementById('mb-housing-status')?.addEventListener('change', () => { syncMbHousingStatusUi(); updateConsentProgress(); });
    document.getElementById('mb-prev-housing-status')?.addEventListener('change', syncMbPriorHousingUi);
    document.getElementById('mb-emp-status')?.addEventListener('change', () => { syncMbEmploymentStatusUi(); updateConsentProgress(); });

    ['mb-first-name', 'mb-last-name'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('input', syncDisplayedName);
    });

    DRAFT_FIELD_IDS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => {
          el.classList.remove('input-invalid', 'is-invalid', 'error');
          const grp = el.closest('.form-group');
          const errMsg = grp ? grp.querySelector('.error-message') : null;
          if (errMsg) errMsg.style.display = 'none';
          saveDraft(activeToken);
          updateConsentProgress();
        });
        el.addEventListener('change', () => {
          el.classList.remove('input-invalid', 'is-invalid', 'error');
          const grp = el.closest('.form-group');
          const errMsg = grp ? grp.querySelector('.error-message') : null;
          if (errMsg) errMsg.style.display = 'none';
          saveDraft(activeToken);
          updateConsentProgress();
        });
      }
    });

    // Multi-step navigation buttons (matches /apply/ per-step btn-next / btn-prev)
    document.querySelectorAll('.js-step-next').forEach((nextBtnEl) => {
      nextBtnEl.addEventListener('click', () => {
        if (!isMethodB || currentStep >= 4) return;
        const err = validateWizardStep(currentStep);
        if (err) {
          showStepAlert(currentStep, err);
          return;
        }
        goToStep(currentStep + 1, { scroll: true });
      });
    });

    document.querySelectorAll('.js-step-prev').forEach((prevBtnEl) => {
      prevBtnEl.addEventListener('click', () => {
        if (!isMethodB || currentStep <= 1) return;
        goToStep(currentStep - 1, { scroll: true });
      });
    });

    function handleStepPillJump(s) {
      if (!isMethodB || s === currentStep) return;
      if (s < currentStep) {
        goToStep(s, { scroll: true });
        return;
      }
      for (let k = currentStep; k < s; k++) {
        const err = validateWizardStep(k);
        if (err) {
          goToStep(k, { scroll: true });
          showStepAlert(k, err);
          return;
        }
      }
      goToStep(s, { scroll: true });
    }

    for (let s = 1; s <= 4; s++) {
      const pstepEl = document.getElementById('pstep-' + s);
      if (pstepEl) {
        pstepEl.addEventListener('click', () => handleStepPillJump(s));
        pstepEl.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            handleStepPillJump(s);
          }
        });
      }
    }

    const mbReviewGrid = document.getElementById('mb-review-grid');
    if (mbReviewGrid) {
      mbReviewGrid.addEventListener('click', (e) => {
        const jumpEl = e.target.closest('[data-jump-step]');
        if (!jumpEl || !isMethodB) return;
        const step = Number(jumpEl.getAttribute('data-jump-step')) || 1;
        goToStep(step, { scroll: true });
      });
      mbReviewGrid.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const jumpEl = e.target.closest('[data-jump-step]');
        if (!jumpEl || !isMethodB) return;
        e.preventDefault();
        const step = Number(jumpEl.getAttribute('data-jump-step')) || 1;
        goToStep(step, { scroll: true });
      });
    }

    const chk1 = document.getElementById('chk-identity');
    const chk2 = document.getElementById('chk-screening');
    const btn = document.getElementById('btn-confirm-consent');
    const btnLabel = document.getElementById('btn-confirm-label');
    const errEl = document.getElementById('consent-error');

    function syncBtn() {
      [chk1, chk2].forEach((c) => {
        const card = c.closest('.custom-checkbox');
        if (card) card.classList.toggle('consent-check-active', c.checked);
      });
      const ready = chk1.checked && chk2.checked;
      btn.disabled = !ready;
      btn.setAttribute('aria-disabled', String(!ready));
      updateConsentProgress();
    }

    chk1.addEventListener('change', syncBtn);
    chk2.addEventListener('change', syncBtn);
    syncBtn();
    applyTranslations();
    goToStep(isMethodB ? 1 : 4, { scroll: false });

    btn.addEventListener('click', async () => {
      if (!chk1.checked || !chk2.checked) return;
      errEl.style.display = 'none';

      let profilePayload;
      if (isMethodB) {
        const check = collectAndValidateMethodB();
        if (check.error) {
          if (check.invalidStep && check.invalidStep !== currentStep) {
            goToStep(check.invalidStep, { scroll: true });
            showStepAlert(check.invalidStep, check.error);
          } else {
            errEl.textContent = check.error;
            errEl.style.display = 'block';
          }
          return;
        }
        profilePayload = check.profile;
      }
      const paymentPrefs = collectPaymentPrefs();

      btn.disabled = true;
      btn.dataset.submitting = '1';
      btn.setAttribute('aria-disabled', 'true');
      btn.classList.add('loading');
      if (btnLabel) btnLabel.textContent = t('submitting');

      try {
        let postResp;
        let postJson;
        if (isSyncMode) {
          postResp = await fetch(`${baseUrl}/household-sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: anonKey },
            body: JSON.stringify({
              action: 'complete_member',
              token: syncTokenValue,
              screening_consent: true,
              consent_version: '2.0',
              member_payload: profilePayload,
              ...(paymentPrefs ? { payment_preferences: paymentPrefs } : {}),
            }),
          });
          postJson = await postResp.json().catch(() => ({}));
          if (!postResp.ok || !postJson.success) {
            throw new Error(postJson.error || 'Could not save your details. Please try again.');
          }
        } else {
          const reqBody = { token: consentToken, consent: true };
          if (profilePayload) reqBody.profile = profilePayload;
          if (paymentPrefs) reqBody.payment_preferences = paymentPrefs;

          postResp = await fetch(`${baseUrl}/confirm-co-applicant-screening`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: anonKey,
            },
            body: JSON.stringify(reqBody),
          });
          postJson = await postResp.json().catch(() => ({}));
          if (!postResp.ok || !postJson.success) {
            throw new Error(postJson.error || 'Could not record consent. Please try again.');
          }
        }

        renderSuccessScreen(postJson, appId);
      } catch (err) {
        errEl.textContent = err.message || 'An error occurred. Please try again.';
        errEl.style.display = 'block';
        delete btn.dataset.submitting;
        btn.disabled = false;
        btn.classList.remove('loading');
        btn.setAttribute('aria-disabled', 'false');
        if (btnLabel) btnLabel.textContent = isMethodB ? t('btnSubmitMethodB') : t('btnSubmitMethodA');
      }
    });

    showState('form');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      let tries = 0;
      (function waitCfg() {
        if (typeof CONFIG !== 'undefined') return init();
        if (++tries < 30) return setTimeout(waitCfg, 100);
        init();
      })();
    });
  } else {
    let tries = 0;
    (function waitCfg() {
      if (typeof CONFIG !== 'undefined') return init();
      if (++tries < 30) return setTimeout(waitCfg, 100);
      init();
    })();
  }
})();
