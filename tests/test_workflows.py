import re
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from app import create_app, parse_donation_datetime
from models import (
    ContactMessage, ContentReport, FoodDonation, FoodRequest, Notification, User, db,
)


class FoodShareWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.upload_dir = tempfile.TemporaryDirectory()
        self.app = create_app({
            "TESTING": True,
            "SECRET_KEY": "test-key",
            "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:",
            "UPLOAD_FOLDER": self.upload_dir.name,
        })
        self.client = self.app.test_client()
        with self.app.app_context():
            admin = User(full_name="Test Admin", email="admin@example.test", role="admin")
            admin.set_password("SecureAdminPassword2026!")
            db.session.add(admin)
            db.session.commit()

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()
        self.upload_dir.cleanup()

    def csrf_token(self, client=None, path="/"):
        response = (client or self.client).get(path)
        match = re.search(rb'name="csrf_token" value="([^"]+)"', response.data)
        self.assertIsNotNone(match, response.data.decode("utf-8", errors="replace"))
        return match.group(1).decode()

    def register(self, email, role, name):
        token = self.csrf_token(path="/register")
        response = self.client.post("/register", data={
            "csrf_token": token,
            "full_name": name,
            "email": email,
            "phone": "5550123456",
            "role": role,
            "address": "Community Centre",
            "password": "StrongPassword123!",
            "confirm_password": "StrongPassword123!",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Welcome to FoodShare", response.data)

    def login(self, email, password="StrongPassword123!"):
        token = self.csrf_token(path="/login")
        response = self.client.post("/login", data={
            "csrf_token": token, "email": email, "password": password,
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        return response

    def test_admin_dashboard_renders_chart_when_no_donations_exist(self):
        self.login("admin@example.test", "SecureAdminPassword2026!")

        response = self.client.get("/admin")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data.count(b'style="width: 0%"'), 6)

    def test_public_contact_page_shows_admin_numbers_without_exposing_member_numbers(self):
        with self.app.app_context():
            member = User(
                full_name="Opted-in Member", email="opted-in@example.test",
                phone="5550198765", role="donor", contact_sharing_enabled=True,
            )
            member.set_password("StrongPassword123!")
            db.session.add(member)
            admin = User.query.filter_by(email="admin@example.test").one()
            admin.phone = "5550100000"
            db.session.commit()

        response = self.client.get("/contact")

        self.assertEqual(response.status_code, 200)
        for phone in (b"8073689340", b"7012769550", b"7338224180", b"8217481361"):
            self.assertIn(phone, response.data)
        self.assertIn(b"data-contact-place-search", response.data)
        self.assertIn(b"not FoodShare registrations", response.data)
        self.assertIn(b"static/js/contact.js", response.data)
        self.assertNotIn(b"5550198765", response.data)
        self.assertNotIn(b"5550100000", response.data)

    def test_admin_nearby_map_offers_all_local_place_types(self):
        with self.app.app_context():
            admin_id = User.query.filter_by(email="admin@example.test").one().id
            donor = User(full_name="Nearby Donor", email="nearby-donor@example.test", role="donor")
            donor.set_password("TestPassword123!")
            receiver = User(full_name="Nearby Receiver", email="nearby-receiver@example.test", role="receiver")
            receiver.set_password("TestPassword123!")
            db.session.add_all([donor, receiver])
            db.session.commit()
            donor_id = donor.id
            receiver_id = receiver.id

        for user_id in (admin_id, donor_id, receiver_id):
            with self.client.session_transaction() as session:
                session["user_id"] = user_id
            response = self.client.get("/nearby")
            self.assertEqual(response.status_code, 200)
            self.assertIn(b'data-locate-user', response.data)
            self.assertIn(b'<option value="all">NGOs, hotels and restaurants</option>', response.data)

    def test_admin_can_delete_account_and_associated_records(self):
        with self.app.app_context():
            admin_id = User.query.filter_by(email="admin@example.test").one().id
            donor = User(full_name="Donor", email="delete-donor@example.test", role="donor")
            receiver = User(full_name="Receiver", email="delete-receiver@example.test", role="receiver")
            donor.set_password("TestPassword123!")
            receiver.set_password("TestPassword123!")
            db.session.add_all([donor, receiver])
            db.session.flush()
            donation = FoodDonation(
                donor_id=donor.id, food_name="Bread", category="Bakery", quantity=2,
                quantity_remaining=2, preparation_datetime=datetime.now(),
                expiry_datetime=datetime.now() + timedelta(days=1), pickup_address="Market",
            )
            db.session.add(donation)
            db.session.flush()
            food_request = FoodRequest(
                donation_id=donation.id, receiver_id=receiver.id, requested_quantity=1,
            )
            db.session.add_all([
                food_request,
                Notification(user_id=donor.id, message="Test notification"),
                ContentReport(
                    reporter_id=receiver.id, target_user_id=donor.id,
                    reason="Account concern",
                ),
                ContentReport(
                    reporter_id=donor.id, target_user_id=receiver.id,
                    reason="Other concern",
                ),
            ])
            donor_id = donor.id
            db.session.commit()

        with self.client.session_transaction() as session:
            session["user_id"] = admin_id
        token = self.csrf_token(path="/admin")
        response = self.client.post(
            f"/admin/users/{donor_id}/delete", data={"csrf_token": token},
        )

        self.assertEqual(response.status_code, 302)
        with self.app.app_context():
            self.assertIsNone(db.session.get(User, donor_id))
            self.assertEqual(FoodDonation.query.count(), 0)
            self.assertEqual(FoodRequest.query.count(), 0)
            self.assertEqual(Notification.query.count(), 0)
            self.assertEqual(ContentReport.query.count(), 0)

    def test_admin_can_delete_records_and_only_delete_expired_donations(self):
        with self.app.app_context():
            admin_id = User.query.filter_by(email="admin@example.test").one().id
            donor = User(full_name="Donor", email="records-donor@example.test", role="donor")
            receiver = User(full_name="Receiver", email="records-receiver@example.test", role="receiver")
            donor.set_password("TestPassword123!")
            receiver.set_password("TestPassword123!")
            db.session.add_all([donor, receiver])
            db.session.flush()
            expired_donation = FoodDonation(
                donor_id=donor.id, food_name="Expired bread", category="Bakery", quantity=2,
                quantity_remaining=2, preparation_datetime=datetime.now() - timedelta(days=2),
                expiry_datetime=datetime.now() - timedelta(days=1), pickup_address="Market",
                status="expired",
            )
            current_donation = FoodDonation(
                donor_id=donor.id, food_name="Fresh bread", category="Bakery", quantity=2,
                quantity_remaining=2, preparation_datetime=datetime.now(),
                expiry_datetime=datetime.now() + timedelta(days=1), pickup_address="Market",
            )
            db.session.add_all([expired_donation, current_donation])
            db.session.flush()
            expired_request = FoodRequest(
                donation_id=expired_donation.id, receiver_id=receiver.id, requested_quantity=1,
            )
            current_request = FoodRequest(
                donation_id=current_donation.id, receiver_id=receiver.id, requested_quantity=1,
            )
            report = ContentReport(
                reporter_id=receiver.id, donation_id=current_donation.id, reason="Quality concern",
            )
            message = ContactMessage(name="Visitor", email="visitor@example.test", message="Please help.")
            db.session.add_all([expired_request, current_request, report, message])
            db.session.commit()
            expired_donation_id = expired_donation.id
            current_donation_id = current_donation.id
            expired_request_id = expired_request.id
            current_request_id = current_request.id
            report_id = report.id
            message_id = message.id

        with self.client.session_transaction() as session:
            session["user_id"] = admin_id
        token = self.csrf_token(path="/admin")
        dashboard = self.client.get("/admin")
        self.assertEqual(dashboard.status_code, 200)
        self.assertIn(b'<dialog class="confirm-dialog"', dashboard.data)
        self.assertIn(b"Delete expired", dashboard.data)
        self.assertIn(b'data-confirm="Are you sure you want to delete this record?', dashboard.data)

        response = self.client.post(
            f"/admin/donations/{current_donation_id}/delete-expired",
            data={"csrf_token": token},
        )
        self.assertEqual(response.status_code, 400)
        with self.app.app_context():
            self.assertIsNotNone(db.session.get(FoodDonation, current_donation_id))

        for path in (
            f"/admin/requests/{current_request_id}/delete",
            f"/admin/messages/{message_id}/delete",
            f"/admin/reports/{report_id}/delete",
        ):
            response = self.client.post(path, data={"csrf_token": token})
            self.assertEqual(response.status_code, 302)

        response = self.client.post(
            f"/admin/donations/{expired_donation_id}/delete-expired",
            data={"csrf_token": token},
        )
        self.assertEqual(response.status_code, 302)
        with self.app.app_context():
            self.assertIsNone(db.session.get(FoodDonation, expired_donation_id))
            self.assertIsNone(db.session.get(FoodRequest, expired_request_id))
            self.assertIsNone(db.session.get(FoodRequest, current_request_id))
            self.assertIsNone(db.session.get(ContactMessage, message_id))
            self.assertIsNone(db.session.get(ContentReport, report_id))

    def test_donor_listing_destination_survives_login(self):
        self.register("donor@example.test", "donor", "A Donor")
        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/donor")})

        response = self.client.get("/donations/new")
        self.assertEqual(response.status_code, 302)
        self.assertIn("/login?next=/donations/new", response.location)

        token = self.csrf_token(path=response.location)
        response = self.client.post(response.location, data={
            "csrf_token": token,
            "email": "donor@example.test",
            "password": "StrongPassword123!",
            "next": "/donations/new",
        })
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.location, "/donations/new")
        self.assertIn(b"Share a little", self.client.get(response.location).data)

    def test_donation_form_lists_all_food_categories(self):
        self.register("donor@example.test", "donor", "A Donor")

        response = self.client.get("/donations/new")

        self.assertEqual(response.status_code, 200)
        for category in (
            "Prepared meals", "Bakery", "Dairy", "Produce", "Fruit", "Vegetables",
            "Pantry", "Frozen", "Beverages", "Snacks", "Meat", "Seafood", "Other",
        ):
            self.assertIn(category.encode(), response.data)
        self.assertIn(b'id="pickup-state"', response.data)
        self.assertIn(b'id="pickup-district"', response.data)
        self.assertIn(b'data-search-district', response.data)
        self.assertIn(b"<option>Karnataka</option>", response.data)
        self.assertIn(b"<option>Andhra Pradesh</option>", response.data)

    def test_receiver_login_opens_food_finder(self):
        self.register("receiver@example.test", "receiver", "A Receiver")
        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/receiver")})

        response = self.login("receiver@example.test")
        self.assertIn(b"Find something good.", response.data)
        self.assertIn(b"Search food", response.data)

    def test_receiver_empty_food_results_explain_admin_approval(self):
        self.register("receiver@example.test", "receiver", "A Receiver")

        response = self.client.get("/receiver")

        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Only approved, unexpired donations appear here.", response.data)
        self.assertIn(b"New listings stay hidden until an admin approves them.", response.data)

    def test_phone_sharing_requires_each_account_to_opt_in(self):
        with self.app.app_context():
            donor = User(
                full_name="Sharing Donor", email="sharing-donor@example.test",
                phone="5550100001", role="donor",
            )
            receiver = User(
                full_name="Sharing Receiver", email="sharing-receiver@example.test",
                phone="5550100002", role="receiver",
            )
            donor.set_password("TestPassword123!")
            receiver.set_password("TestPassword123!")
            db.session.add_all([donor, receiver])
            db.session.flush()
            donation = FoodDonation(
                donor_id=donor.id, food_name="Shared bread", category="Bakery", quantity=5,
                quantity_remaining=5, preparation_datetime=datetime.now() - timedelta(hours=1),
                expiry_datetime=datetime.now() + timedelta(hours=4), pickup_address="Market",
                latitude=40.7580, longitude=-73.9855, status="available",
            )
            db.session.add(donation)
            db.session.flush()
            food_request = FoodRequest(
                donation_id=donation.id, receiver_id=receiver.id, requested_quantity=1,
            )
            db.session.add(food_request)
            db.session.commit()
            donor_id = donor.id
            receiver_id = receiver.id
            donation_id = donation.id

        with self.client.session_transaction() as session:
            session["user_id"] = receiver_id
        response = self.client.get(f"/donations/{donation_id}")
        self.assertNotIn(b"5550100001", response.data)
        self.assertIn(b"The donor has not enabled phone sharing.", response.data)
        nearby = self.client.get("/nearby")
        self.assertIn(b'"phone": ""', nearby.data)

        token = self.csrf_token(path="/dashboard")
        self.client.post("/account/contact-sharing", data={
            "csrf_token": token, "enabled": "1",
        })
        with self.app.app_context():
            self.assertTrue(db.session.get(User, receiver_id).contact_sharing_enabled)
        response = self.client.get(f"/donations/{donation_id}")
        self.assertNotIn(b"5550100001", response.data)

        with self.client.session_transaction() as session:
            session["user_id"] = donor_id
        token = self.csrf_token(path="/dashboard")
        self.client.post("/account/contact-sharing", data={
            "csrf_token": token, "enabled": "1",
        })
        with self.app.app_context():
            self.assertTrue(db.session.get(User, donor_id).contact_sharing_enabled)

        with self.client.session_transaction() as session:
            session["user_id"] = receiver_id
        response = self.client.get(f"/donations/{donation_id}")
        self.assertIn(b"5550100001", response.data)
        nearby = self.client.get("/nearby")
        self.assertIn(b'"phone": "5550100001"', nearby.data)

        with self.client.session_transaction() as session:
            session["user_id"] = donor_id
        donor_dashboard = self.client.get("/donor")
        self.assertIn(b"5550100002", donor_dashboard.data)

        with self.client.session_transaction() as session:
            session["user_id"] = receiver_id
        token = self.csrf_token(path="/dashboard")
        self.client.post("/account/contact-sharing", data={"csrf_token": token})
        with self.client.session_transaction() as session:
            session["user_id"] = donor_id
        donor_dashboard = self.client.get("/donor")
        self.assertNotIn(b"5550100002", donor_dashboard.data)

    def test_listing_moderation_request_acceptance_and_remaining_quantity(self):
        self.register("donor@example.test", "donor", "A Donor")
        now = datetime.now().replace(second=0, microsecond=0)
        token = self.csrf_token(path="/donations/new")
        response = self.client.post("/donations/new", data={
            "csrf_token": token,
            "food_name": "Vegetable boxes",
            "category": "Bakery",
            "description": "Fresh produce ready today.",
            "quantity": "10",
            "quantity_unit": "boxes",
            "preparation_datetime": (now - timedelta(hours=1)).isoformat(timespec="minutes"),
            "expiry_datetime": (now + timedelta(hours=8)).isoformat(timespec="minutes"),
            "pickup_address": "Main Street",
            "pickup_places": ["Taluk, Bengaluru Urban, Karnataka, India", "Town, Bengaluru Urban, Karnataka, India"],
            "availability_time": "Today",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)

        with self.app.app_context():
            donation = FoodDonation.query.one()
            donation_id = donation.id
            self.assertEqual(donation.status, "pending")
            self.assertEqual(
                donation.pickup_address,
                "Taluk, Bengaluru Urban, Karnataka, India | Town, Bengaluru Urban, Karnataka, India",
            )

        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/donor")})
        self.login("admin@example.test", "SecureAdminPassword2026!")
        token = self.csrf_token(path="/admin")
        response = self.client.post(f"/admin/donations/{donation_id}/moderate", data={
            "csrf_token": token, "action": "approve",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Vegetable boxes", response.data)

        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/admin")})
        self.register("receiver@example.test", "receiver", "A Receiver")
        response = self.client.get(f"/donations/{donation_id}")
        token_match = re.search(rb'name="csrf_token" value="([^"]+)"', response.data)
        self.assertIsNotNone(token_match)
        response = self.client.post(f"/donations/{donation_id}/request", data={
            "csrf_token": token_match.group(1).decode(),
            "requested_quantity": "6",
            "message": "I can pick these up this afternoon.",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        report_response = self.client.post("/reports/new", data={
            "csrf_token": self.csrf_token(path="/receiver"),
            "target_type": "donation",
            "target_id": str(donation_id),
            "reason": "Food safety concern",
            "description": "Please review the storage details.",
        }, follow_redirects=True)
        self.assertIn(b"report was sent", report_response.data)

        with self.app.app_context():
            food_request = FoodRequest.query.one()
            request_id = food_request.id
            self.assertEqual(food_request.request_status, "pending")

        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/receiver")})
        self.login("donor@example.test")
        response = self.client.post(f"/requests/{request_id}/decision", data={
            "csrf_token": self.csrf_token(path="/donor"), "decision": "accepted",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        with self.app.app_context():
            donation = db.session.get(FoodDonation, donation_id)
            food_request = db.session.get(FoodRequest, request_id)
            self.assertEqual(donation.quantity_remaining, 4)
            self.assertEqual(food_request.request_status, "accepted")
        self.client.post("/logout", data={"csrf_token": self.csrf_token(path="/donor")})
        self.login("admin@example.test", "SecureAdminPassword2026!")
        response = self.client.get("/admin")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Please review the storage details.", response.data)
        report_token = self.csrf_token(path="/admin")
        with self.app.app_context():
            from models import ContentReport
            report_id = ContentReport.query.one().id
        response = self.client.post(f"/admin/reports/{report_id}/status", data={
            "csrf_token": report_token, "status": "resolved",
        }, follow_redirects=True)
        self.assertEqual(response.status_code, 200)
        with self.app.app_context():
            from models import ContentReport
            self.assertEqual(db.session.get(ContentReport, report_id).status, "resolved")

    def test_role_guards_and_csrf_protection(self):
        self.register("receiver@example.test", "receiver", "A Receiver")
        response = self.client.get("/admin")
        self.assertEqual(response.status_code, 403)
        response = self.client.post("/logout")
        self.assertEqual(response.status_code, 400)

    def test_registration_requires_address(self):
        token = self.csrf_token(path="/register")
        response = self.client.post("/register", data={
            "csrf_token": token,
            "full_name": "Address Test",
            "email": "address-test@example.test",
            "phone": "5550123456",
            "role": "receiver",
            "address": "   ",
            "password": "StrongPassword123!",
            "confirm_password": "StrongPassword123!",
        }, follow_redirects=True)
        self.assertIn(b"Enter your address.", response.data)
        with self.app.app_context():
            self.assertIsNone(User.query.filter_by(email="address-test@example.test").first())

    def test_registration_requires_exactly_10_digits(self):
        token = self.csrf_token(path="/register")
        form_data = {
            "csrf_token": token,
            "full_name": "Phone Test",
            "email": "phone-test@example.test",
            "role": "receiver",
            "address": "123 Test Street",
            "password": "StrongPassword123!",
            "confirm_password": "StrongPassword123!",
        }
        for invalid_phone in ("hdhdhdhdhd", "123456789", "12345678901", "555-012345"):
            token = self.csrf_token(path="/register")
            response = self.client.post("/register", data={
                **form_data, "csrf_token": token, "phone": invalid_phone,
            }, follow_redirects=True)
            self.assertIn(b"Enter a phone number containing exactly 10 digits.", response.data)
        with self.app.app_context():
            self.assertIsNone(User.query.filter_by(email="phone-test@example.test").first())

        token = self.csrf_token(path="/register")
        response = self.client.post("/register", data={
            **form_data, "csrf_token": token, "phone": "5550123456",
        }, follow_redirects=True)
        self.assertIn(b"Welcome to FoodShare", response.data)
        with self.app.app_context():
            user = User.query.filter_by(email="phone-test@example.test").one()
            self.assertEqual(user.phone, "5550123456")

    def test_geographic_distance_api_filters_and_sorts(self):
        with self.app.app_context():
            donor = User(full_name="Map Donor", email="mapdonor@example.test", role="donor")
            donor.set_password("StrongPassword123!")
            db.session.add(donor)
            db.session.flush()
            now = datetime.now()
            for name, lat, lng in (
                ("Nearby", 40.7580, -73.9855),
                ("Far away", 41.8781, -87.6298),
            ):
                db.session.add(FoodDonation(
                    donor_id=donor.id, food_name=name, category="Bakery", quantity=5,
                    quantity_remaining=5, quantity_unit="servings",
                    preparation_datetime=now - timedelta(hours=1),
                    expiry_datetime=now + timedelta(hours=4), pickup_address="Market",
                    latitude=lat, longitude=lng, status="available",
                ))
            db.session.commit()
        self.register("mapreceiver@example.test", "receiver", "Map Receiver")
        response = self.client.get("/api/donations?lat=40.7580&lng=-73.9855&radius_km=10")
        self.assertEqual(response.status_code, 200)
        items = response.get_json()
        self.assertEqual([item["name"] for item in items], ["Nearby"])
        self.assertEqual(items[0]["distance_km"], 0)

    def test_nearby_map_shows_openstreetmap_search_without_api_key(self):
        self.register("placesreceiver@example.test", "receiver", "Places Receiver")

        response = self.client.get("/nearby")

        self.assertEqual(response.status_code, 200)
        self.assertIn(b'<option value="all">NGOs, hotels and restaurants</option>', response.data)
        self.assertIn(b'value="hotel_restaurant">Hotels and restaurants', response.data)
        self.assertIn(b'value="community">NGOs, charities and food banks', response.data)
        self.assertIn(b"within 5 km", response.data)
        self.assertIn(b"data-place-area", response.data)
        self.assertIn(b"openstreetmap.org/copyright", response.data)

        with self.client.session_transaction() as session:
            session.clear()
        self.register("placesdonor@example.test", "donor", "Places Donor")
        donor_map = self.client.get("/nearby")
        self.assertIn(b'<option value="all">NGOs, hotels and restaurants</option>', donor_map.data)
        self.assertIn(b'value="community">NGOs, charities and food banks', donor_map.data)
        self.assertIn(b'value="hotel_restaurant">Hotels and restaurants', donor_map.data)
        donation_form = self.client.get("/donations/new")
        self.assertIn(b"Find NGOs within 5 km", donation_form.data)

    def test_map_and_donation_details_show_donor_contacts_to_signed_in_users(self):
        with self.app.app_context():
            donor = User(
                full_name="Map Donor", email="mapdonor@example.test",
                phone="+1 (555) 010-2000", role="donor", contact_sharing_enabled=True,
            )
            receiver = User(
                full_name="Map Receiver", email="mapreceiver@example.test",
                phone="555-0199", address="Community Centre", role="receiver",
                contact_sharing_enabled=True,
            )
            donor.set_password("StrongPassword123!")
            receiver.set_password("StrongPassword123!")
            db.session.add_all([donor, receiver])
            db.session.flush()
            donation = FoodDonation(
                donor_id=donor.id, food_name="Fresh bread", category="Bakery", quantity=5,
                quantity_remaining=5, quantity_unit="boxes",
                preparation_datetime=datetime.now() - timedelta(hours=1),
                expiry_datetime=datetime.now() + timedelta(hours=4), pickup_address="Market",
                latitude=40.7580, longitude=-73.9855, status="available",
            )
            db.session.add(donation)
            db.session.commit()
            donation_id = donation.id
            receiver_id = receiver.id

        with self.client.session_transaction() as session:
            session["user_id"] = receiver_id
        nearby = self.client.get("/nearby")
        self.assertEqual(nearby.status_code, 200)
        self.assertIn(b'"phone": "+1 (555) 010-2000"', nearby.data)
        self.assertIn(b'"email": "mapdonor@example.test"', nearby.data)

        details = self.client.get(f"/donations/{donation_id}")
        self.assertEqual(details.status_code, 200)
        self.assertIn(b'href="tel:+15550102000"', details.data)
        self.assertIn(b'href="mailto:mapdonor@example.test"', details.data)

        with self.client.session_transaction() as session:
            session.clear()
        anonymous_details = self.client.get(f"/donations/{donation_id}")
        self.assertNotIn(b"mapdonor@example.test", anonymous_details.data)

        with self.app.app_context():
            admin_id = User.query.filter_by(email="admin@example.test").one().id
        with self.client.session_transaction() as session:
            session["user_id"] = admin_id
        admin_dashboard = self.client.get("/admin")
        self.assertEqual(admin_dashboard.status_code, 200)
        self.assertIn(b"555-0199", admin_dashboard.data)
        self.assertIn(b"Community Centre", admin_dashboard.data)

    def test_expired_unrequested_listings_and_images_are_deleted(self):
        with self.app.app_context():
            donor = User(full_name="Expired Donor", email="expired@example.test", role="donor")
            donor.set_password("StrongPassword123!")
            db.session.add(donor)
            db.session.flush()
            image_path = Path(self.upload_dir.name) / "expired.jpg"
            image_path.write_bytes(b"test image")
            donation = FoodDonation(
                donor_id=donor.id, food_name="Past-date meal", category="Bakery",
                quantity=2, quantity_remaining=2, quantity_unit="servings",
                preparation_datetime=datetime.now() - timedelta(days=2),
                expiry_datetime=datetime.now() - timedelta(days=1),
                pickup_address="Old address", status="available", image=image_path.name,
            )
            db.session.add(donation)
            db.session.commit()
            donation_id = donation.id
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        with self.app.app_context():
            self.assertIsNone(db.session.get(FoodDonation, donation_id))
        self.assertFalse(image_path.exists())

    def test_expired_listings_with_requests_are_retained_and_closed(self):
        with self.app.app_context():
            donor = User(full_name="Requested Donor", email="requested@example.test", role="donor")
            receiver = User(full_name="Requester", email="requester@example.test", role="receiver")
            donor.set_password("StrongPassword123!")
            receiver.set_password("StrongPassword123!")
            db.session.add_all([donor, receiver])
            db.session.flush()
            donation = FoodDonation(
                donor_id=donor.id, food_name="Requested meal", category="Bakery",
                quantity=2, quantity_remaining=2, quantity_unit="servings",
                preparation_datetime=datetime.now() - timedelta(days=2),
                expiry_datetime=datetime.now() - timedelta(days=1),
                pickup_address="Old address", status="available",
            )
            db.session.add(donation)
            db.session.flush()
            food_request = FoodRequest(
                donation_id=donation.id, receiver_id=receiver.id, requested_quantity=1,
            )
            db.session.add(food_request)
            db.session.commit()
            donation_id = donation.id
            request_id = food_request.id

        self.login("requested@example.test")
        response = self.client.get("/donor")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(b"Requested meal", response.data)
        with self.app.app_context():
            self.assertEqual(db.session.get(FoodDonation, donation_id).status, "expired")
            self.assertEqual(db.session.get(FoodRequest, request_id).request_status, "rejected")

    def test_admin_can_reset_a_member_password(self):
        with self.app.app_context():
            member = User(full_name="Reset Member", email="reset-member@example.test", role="receiver")
            member.set_password("OldPassword123!")
            db.session.add(member)
            db.session.commit()
            member_id = member.id

        self.login("admin@example.test", "SecureAdminPassword2026!")
        token = self.csrf_token(path="/admin")
        response = self.client.post(
            f"/admin/users/{member_id}/reset-password",
            data={
                "csrf_token": token,
                "password": "NewPassword123!",
                "confirm_password": "NewPassword123!",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"password was reset successfully", response.data)

        with self.app.app_context():
            member = db.session.get(User, member_id)
            self.assertTrue(member.check_password("NewPassword123!"))
            self.assertFalse(member.check_password("OldPassword123!"))

    def test_ist_donation_time_is_stored_as_utc(self):
        utc_value = parse_donation_datetime("", "2026-11-27", "12:30", "PM")
        self.assertEqual(utc_value.strftime("%Y-%m-%d %H:%M"), "2026-11-27 07:00")

    def test_admin_can_reset_an_admin_account_password(self):
        self.login("admin@example.test", "SecureAdminPassword2026!")
        with self.app.app_context():
            admin = User.query.filter_by(email="admin@example.test").one()
            admin_id = admin.id

        token = self.csrf_token(path="/admin")
        response = self.client.post(
            f"/admin/users/{admin_id}/reset-password",
            data={
                "csrf_token": token,
                "password": "ResetAdminPassword2026!",
                "confirm_password": "ResetAdminPassword2026!",
            },
            follow_redirects=True,
        )
        self.assertEqual(response.status_code, 200)
        with self.app.app_context():
            admin = db.session.get(User, admin_id)
            self.assertTrue(admin.check_password("ResetAdminPassword2026!"))


if __name__ == "__main__":
    unittest.main()
