import type { EnquiryCategory } from "@workspace/db";

/** Human-readable labels shared by the API, spreadsheet, and notifications. */
export const CATEGORY_LABELS: Record<EnquiryCategory, string> = {
  recruiter: "Company / HR / Recruiter",
  technical_team: "Software Team / Technical Team",
  founder: "Startup Founder / Entrepreneur",
  client: "Client / Business Owner",
  developer_student: "Developer / Student",
  mentor: "Mentor / Experienced Professional",
  general: "General Visitor / Other",
};

/** Friendly field labels used in server-side validation messages. */
export const FIELD_LABELS: Record<string, string> = {
  fullName: "Full name",
  email: "Email address",
  designation: "Designation",
  organization: "Company / organization",
  businessType: "Business type",
  website: "Website",
  opportunityType: "Opportunity type",
  jobTitle: "Job title",
  jobDescription: "Job description",
  workMode: "Work mode",
  startupStage: "Startup stage",
  contactPurpose: "Contact purpose",
  projectDescription: "Project description",
  requiredTechnologies: "Required technologies",
  expectedContribution: "Expected contribution",
  engagementModel: "Engagement model",
  budgetRange: "Budget range",
  compensationRange: "Compensation / stipend range",
  expectedStartDate: "Expected start date / timeline",
  deadline: "Deadline",
  requiredFeatures: "Required features",
  skills: "Skills and technologies",
  availability: "Availability",
  guidanceTopic: "Guidance topic",
  communicationMethod: "Communication method",
  referenceLinks: "Reference links",
  profileUrl: "Profile URL",
  additionalMessage: "Message",
};

/** Fields every visitor of a category must supply (spec §2). */
export const REQUIRED_FIELDS: Record<EnquiryCategory, string[]> = {
  recruiter: [
    "fullName",
    "email",
    "designation",
    "organization",
    "opportunityType",
    "jobTitle",
    "jobDescription",
    "workMode",
  ],
  technical_team: [
    "fullName",
    "email",
    "designation",
    "organization",
    "contactPurpose",
    "projectDescription",
    "requiredTechnologies",
    "expectedContribution",
    "expectedStartDate",
  ],
  founder: [
    "fullName",
    "email",
    "organization",
    "designation",
    "startupStage",
    "contactPurpose",
    "projectDescription",
    "requiredTechnologies",
    "engagementModel",
    "expectedStartDate",
  ],
  client: [
    "fullName",
    "email",
    "organization",
    "businessType",
    "contactPurpose",
    "projectDescription",
    "requiredFeatures",
    "budgetRange",
    "deadline",
  ],
  developer_student: [
    "fullName",
    "email",
    "designation",
    "contactPurpose",
    "skills",
    "projectDescription",
    "expectedContribution",
    "availability",
  ],
  mentor: [
    "fullName",
    "email",
    "designation",
    "skills",
    "organization",
    "contactPurpose",
    "guidanceTopic",
    "communicationMethod",
  ],
  general: ["fullName", "contactPurpose", "additionalMessage"],
};

/**
 * Category-specific required-field extras (spec §2.6): a mentor's availability
 * is only required when a meeting (video call) is requested. Email stays
 * optional for General visitors who do not want a reply (spec §2.7).
 */
export function requiredFieldsFor(
  category: EnquiryCategory,
  input: Record<string, unknown>,
): string[] {
  const required = [...REQUIRED_FIELDS[category]];
  if (
    category === "mentor" &&
    String(input.communicationMethod ?? "").trim() === "Video Call"
  ) {
    required.push("availability");
  }
  return required;
}
