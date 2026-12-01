# Project Closure and Outlook for Customer Portal 2.0

**Summary of the Meeting**
During the meeting, the goals and implementation plan for the "Customer Portal 2.0" project were discussed, including client survey results, the definition of functional requirements for the first version, and the approval of the temporary schedule. Participants agreed on the structure of the first phase: it will include document upload capabilities, a timeline view for request statuses, and an initial service request requiring dispatcher manual approval. It was decided to discontinue chatbots and online cancellations. A pilot phase is planned involving a test group of 15–20 clients, along with the integration of an automated process for sending PDF invoice files into the system after account creation.

**Key Decisions**
*   **Structure of Phase 1:** The portal will consist of three modules: 1) Document Upload (Requisites, Contracts); 2) Status Display via Timeline; 3) Service Request with Dispatcher Manual Review.
*   **Discontinuation of Chatbots:** Clients do not wish to use chatbots for communication.
*   **Discontinuation of Online Cancellations:** Online service cancellation services are temporarily excluded; services will be scheduled based on prior requests and confirmed by dispatchers.
*   **Release Schedule:** Version 1.0 must be ready for public launch at the beginning of March 2027.
*   **Pilot Group:** Selected 15–20 existing clients as the test audience to verify functionality.
*   **Data Security:** A script for metadata document cleanup does not delete files but instead places them in a separate error-checking process.
*   **Invoice Integration:** Automatic transfer of PDF invoice files into the system after account creation must be implemented.

**Tasks**

| Responsible | Task | Deadline | Segment Transcript | Segment Code |
| :--- | :--- | :--- | :--- | :--- |
| Ayşe | Development and deployment of a script to clean metadata documents (without file deletion) | December | Backend-Development | [00:04:35](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Ayşe | Creation of an API for integration with documentation and Timeline Events | January | Backend-Development | [00:09:25](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Jonas | Creation of basic frontend (Routing, Login) | From November 18, 2026 | Frontend-Development | [00:09:00](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Miriam | Design testing on Click-dummy tests | Start of December | UX-Design | [00:08:25](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Miriam | Determination of color palette for WCAG AA contrast | End of December | UX-Design | [00:12:25](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Claudia | Compilation of a list of 20 candidates for the pilot group | End of November | Customer Support | [00:09:55](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Herr Berger | Attraction of 6–8 test clients from his own business | December | Sales (Guest) | [00:09:38](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |
| Herr Berger | Discussion and approval of price/license with management | Before meeting | All Participants | [00:15:15](https://www.youtube.com/watch?v=Z9Qy6sT8KjE) |

**Key Discussions**
*   **Interface Selection:** Participants discussed three options for the main page. Option B (timeline) was chosen as it better answers the question "what is happening to me," but the final design decision will depend on Click-dummy test results.
*   **Service Functionality:** Developers opposed including online scheduling in Phase 1, as it requires significant time investment and could disrupt launch deadlines. Instead, a simple service request form was proposed, where dispatchers manually confirm time and location.
*   **Security:** Client Support feared that cleaning metadata files would lead to deletion of important documents. The solution was to use separate error checking and logging instead of deletion.
*   **Project Goals:** The project should not generate direct financial benefits; rather, it serves as an instrument for reducing service costs and decreasing contract termination frequency.
