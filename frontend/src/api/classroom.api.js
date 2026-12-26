import apiClient from "../lib/apiClient.js";

export const fetchClassroomEnabledApi = () => apiClient.get("/integrations/google-classroom/enabled");
export const fetchClassroomStatusApi = () => apiClient.get("/integrations/google-classroom/status");
export const getClassroomConnectUrlApi = () => apiClient.get("/integrations/google-classroom/connect");
export const disconnectClassroomApi = () => apiClient.post("/integrations/google-classroom/disconnect");
export const fetchClassroomCoursesApi = () => apiClient.get("/integrations/google-classroom/courses");
export const importClassroomCourseApi = (googleCourseId) => apiClient.post(`/integrations/google-classroom/courses/${googleCourseId}/import`);
export const fetchGroupClassroomLinkApi = (groupId) => apiClient.get(`/integrations/google-classroom/groups/${groupId}/link`);
export const syncClassroomRosterApi = (linkId) => apiClient.post(`/integrations/google-classroom/links/${linkId}/sync`);
