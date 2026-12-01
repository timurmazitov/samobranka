# Customer Portal 2.0: Strategy and Implementation Plan

## Summary
During the meeting, key goals, functional requirements, and implementation timelines for the "Customer Portal 2.0" project were discussed. Customers identified primary pain points: document access (71%), request status tracking (64%), and scheduling maintenance appointments (52%). A significant limitation was the rejection of chatbots (38%). Developers and product managers agreed on the structure for the first phase: document access, timeline visualization of statuses, and manual approval requests for maintenance services. To ensure data quality, a rule was established that the file cleaning script should not delete documents, and all non-compliant data must be routed to a separate queue for support. The pilot phase is planned to begin with 10–15 customers at the start of March, along with the integration of PDF document upload automation from accounting.

## Key Decisions
*   **Functional Structure:** Level 1 includes document access, Timeline status visualization, and the ability to request maintenance appointments (without online booking).
*   **Chatbot Rejection:** Users categorically rejected chatbots (38%), which excludes this functionality from Level 1.
*   **Booking Limitations:** Online booking is excluded in favor of manual scheduling via Disposition; specific time slots are not indicated.
*   **Data Quality:** The file cleaning script must operate without deleting documents, and all discrepancies should be flagged for support.
*   **Launch Plan:** A pilot phase with 10–15 customers is scheduled for early March.
*   **Security:** Data will not be deleted during cleanup; all non-compliant data will be routed to a separate queue.

## Tasks

| Responsible | Task | Deadline | Transcript Segment | Segment ID |
| :--- | :--- | :--- | :--- | :--- |
| Ayşe | Development and deployment of the file cleaning script (queue creation) | December | Backend-Development | [00:04:35](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:05:20](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Ayşe | API deployment for documents and Timeline Events | January | Backend-Development | [00:09:25](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Jonas | Creation of basic frontend (Routing, Login, components) | December | Frontend-Development | [00:08:40](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:09:00](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Miriam | Design testing with 8–10 customers and final design phase | December | UX-Design | [00:08:25](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:12:25](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Miriam | Color palette contrast check (WCAG AA) | December | UX-Design | [00:12:25](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:12:35](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Ayşe | API development for connection to the accounting system | January | Backend-Development | [00:10:48](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Ayşe | Writing and deployment of the file cleaning script with data deletion check | December | Backend-Development | [00:04:35](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:05:20](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Ayşe | Queue creation for non-compliant documents | December | Backend-Development | [00:05:20](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:05:28](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Herr Berger | Recruitment of 6–8 pilot customers from the own warehouse | December | Sales (Guest) | [00:09:38](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:09:55](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Claudia | Collection and preparation of a candidate list for the pilot phase | November | Customer Support | [00:09:55](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:11:35](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Claudia | Team training on portal usage | December | Customer Support | [00:11:35](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:11:52](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |
| Herr Berger | Confirmation of 6–8 pilot customers for launch | December | Sales (Guest) | [00:09:38](https://www.youtube.com/watch?v=Z1987s2Xt6Y) - [00:09:55](https://www.youtube.com/watch?v=Z1987s2Xt6Y) |

## Key Discussions
*   **Customer Priorities:** The focus is primarily on document access, request statuses, and maintenance planning. The rejection of chatbots and online booking became a key factor in defining Level 1 functionality.
*   **Technical Implementation:** Developers discussed the need for an Event Model in the Backend for Timeline, which requires investment. File cleaning must be safe (without deleting data).
*   **Business Logic:** Booking was replaced with manual scheduling via Disposition, as it is more cost-effective and efficient for sales than integrating with existing calendars.
*   **Risks:** Three main risks were identified: lack of accounting API connection, errors during file cleanup, and Support overload. All risks were accounted for and mitigated in the action plan.
*   **Organizational Matters:** Rescheduling regular meetings to days of the week; the location question was resolved in favor of the office (not a portrait).
