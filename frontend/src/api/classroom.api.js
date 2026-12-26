import apiClient from "../lib/apiClient.js";

export const fetchClassroomEnabledApi = () => apiClient.get("/integrations/google-classroom/enabled");
export const fetchClassroomStatusApi = () => apiClient.get("/integrations/google-classroom/status");
export const getClassroomConnectUrlApi = () => apiClient.get("/integrations/google-classroom/connect");
export const disconnectClassroomApi = () => apiClient.post("/integrations/google-classroom/disconnect");
export const fetchClassroomCoursesApi = () => apiClient.get("/integrations/google-classroom/courses");
export const importClassroomCourseApi = (googleCourseId) => apiClient.post(`/integrations/google-classroom/courses/${googleCourseId}/import`);
export const fetchGroupClassroomLinkApi = (groupId) => apiClient.get(`/integrations/google-classroom/groups/${groupId}/link`);
export const syncClassroomRosterApi = (linkId) => apiClient.post(`/integrations/google-classroom/links/${linkId}/sync`);
export const fetchMyClassroomLinksApi = () => apiClient.get("/integrations/google-classroom/links");
export const fetchClassroomPostingsApi = (assessmentId) => apiClient.get(`/integrations/google-classroom/assessments/${assessmentId}/postings`);
export const postAssessmentToClassroomApi = (assessmentId, body) => apiClient.post(`/integrations/google-classroom/assessments/${assessmentId}/post`, body);
export const updateClassroomPostingApi = (postingId, body) => apiClient.put(`/integrations/google-classroom/postings/${postingId}`, body);
export const syncClassroomGradesApi = (postingId) => apiClient.post(`/integrations/google-classroom/postings/${postingId}/sync-grades`);
export const fetchClassroomGradeLogApi = (postingId) => apiClient.get(`/integrations/google-classroom/postings/${postingId}/grade-log`);
